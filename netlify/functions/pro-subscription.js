import { Environment, VerificationException, VerificationStatus } from "@apple/app-store-server-library";
import { appleStore, belongsTo, bestEntitlement, billingMode, environmentsFor, result, storeDatabase, verifyAthlete } from "./_store-subscription.js";
import { reconcile } from "./_store-reconcile.js";

const OWNED_ELSEWHERE = "This App Store subscription belongs to another 0VERTRAINED account.";
const chain = row => row.environment + ":" + row.original_transaction_id;

export default async function subscription(req, context) {
  if (!["GET", "POST"].includes(req.method)) return result(405, { error: "Use GET or POST." });
  const mode = billingMode(req, context);
  if (!mode) return result(503, { error: "Purchases are not open." });
  try {
    const owner = await verifyAthlete(req, mode);
    if (!owner) return result(401, { error: "Sign in to manage a subscription." });
    const environments = environmentsFor(owner, mode);
    if (!environments.length) return result(403, { error: "This athlete is not enrolled for purchase testing." });
    const db = storeDatabase(mode);
    if (!await db.admitted(owner)) return result(403, { error: "Finish account admission before purchasing." });
    // Build each verifier up front, so a broken store configuration fails
    // before the app opens Apple's payment sheet. Every Apple query for a row
    // uses that row's own environment.
    const stores = new Map(environments.map(environment => [environment, appleStore(environment)]));
    const filter = { user_id: "eq." + owner, ...(environments.length === 1 && { environment: "eq." + environments[0] }) };
    let rows = await db.rows(filter);
    let ownedByAnotherAccount = false;
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (typeof body.transaction !== "string" || body.transaction.length > 64_000) return result(400, { error: "Missing Apple transaction." });
      // Check the original signature, product and account before using a client-supplied purchase.
      // Apple's guidance: verify in Production, and retry in Sandbox when the
      // transaction comes from there (App Review and TestFlight purchases).
      let store, transaction;
      for (const environment of environments) {
        store = stores.get(environment);
        try {
          transaction = await store.verifier.verifyAndDecodeTransaction(body.transaction);
          break;
        } catch (error) {
          const otherEnvironment = error instanceof VerificationException && error.status === VerificationStatus.INVALID_ENVIRONMENT;
          if (!otherEnvironment || environment === environments.at(-1)) {
            return result(422, { error: "Apple could not verify this transaction for this storefront. Please retry or contact support." });
          }
        }
      }
      if (!belongsTo(transaction, owner, store.environment)) {
        const holder = typeof transaction?.appAccountToken === "string" ? transaction.appAccountToken.toLowerCase() : null;
        if (belongsTo(transaction, holder, store.environment)) return result(403, { error: OWNED_ELSEWHERE, ownedByAnotherAccount: true });
        return result(403, { error: "This purchase belongs to another athlete or product." });
      }
      ownedByAnotherAccount = !await reconcile(store, db, owner, transaction.originalTransactionId);
      rows = await db.rows(filter);
    } else {
      // Notifications normally keep this current. Reconcile missed notifications
      // after returning to the app, including expired rows that may have renewed.
      // Each row stands alone: one now held by another athlete is dropped here.
      // On the live backend a Sandbox row (an App Review or TestFlight
      // purchase) may be one Apple no longer answers for, so a failed Sandbox
      // lookup only drops that row; Production rows still fail the request.
      const stale = rows.filter(row => environments.includes(row.environment) && Date.now() - Date.parse(row.checked_at) >= 15 * 60_000);
      const moved = new Set(), unverified = new Set();
      for (const row of stale) {
        const checkedAt = new Date().toISOString();
        try {
          if (!await reconcile(stores.get(row.environment), db, owner, row.original_transaction_id)) moved.add(chain(row));
        } catch (error) {
          if (mode !== "live" || row.environment !== Environment.SANDBOX) throw error;
          unverified.add(chain(row));
          // Record it as lapsed so it isn't looked up again on every request.
          try {
            await db.apply({ p_environment: row.environment, p_original: row.original_transaction_id, p_owner: owner,
              p_product: row.product_id, p_active_until: null, p_checked_at: checkedAt });
          } catch { /* it stays excluded from this answer either way */ }
        }
      }
      if (stale.length) rows = (await db.rows(filter)).filter(row => !moved.has(chain(row)) && !unverified.has(chain(row)));
      ownedByAnotherAccount = moved.size > 0;
    }
    return result(200, { owner, ...bestEntitlement(rows), ...(ownedByAnotherAccount && { ownedByAnotherAccount: true }) });
  } catch {
    return result(503, { error: "Subscription verification is temporarily unavailable. Try again." });
  }
}
export const config = { path: "/api/pro-subscription" };
