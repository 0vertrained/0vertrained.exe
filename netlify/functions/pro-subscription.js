import { APIException, Environment, VerificationException, VerificationStatus } from "@apple/app-store-server-library";
import { appleStore, belongsTo, bestEntitlement, billingMode, environmentsFor, result, storeDatabase, verifyAthlete } from "./_store-subscription.js";
import { reconcile } from "./_store-reconcile.js";

const OWNED_ELSEWHERE = "This App Store subscription belongs to another 0VERTRAINED account.";
const chain = row => row.environment + ":" + row.original_transaction_id;

// Whether a failed lookup is Apple's answer that the purchase is gone for
// good: currentAppleStatus found no such chain or a chain for another product,
// Apple refused the query (a 4xx other than 401, 403 or 429), or the signed
// data failed verification for a reason a retry won't change. Anything else (a
// network failure, a 429 or 5xx, a retryable verification failure, a database
// error) may pass, and a 401 or 403 means Apple refused our own App Store key,
// so none of those says anything about the subscription.
const GONE = new Set(["Transaction not found in subscription group", "Purchase ownership mismatch"]);
function goneForGood(error) {
  if (error instanceof APIException) return error.httpStatusCode >= 400 && error.httpStatusCode < 500 && ![401, 403, 429].includes(error.httpStatusCode);
  if (error instanceof VerificationException) return error.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE;
  return GONE.has(error?.message);
}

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
      // purchase) may be one Apple no longer answers for. When Apple says so,
      // the row is recorded as lapsed and dropped. When the lookup only failed
      // this time, the row keeps its stored state: it leaves this answer only
      // if a checked row already grants Pro, and otherwise the request fails,
      // so the app keeps the entitlement it has. Production rows always fail
      // the request.
      const stale = rows.filter(row => environments.includes(row.environment) && Date.now() - Date.parse(row.checked_at) >= 15 * 60_000);
      const moved = new Set(), lapsed = new Set(), unchecked = new Set();
      for (const row of stale) {
        const checkedAt = new Date().toISOString();
        try {
          if (!await reconcile(stores.get(row.environment), db, owner, row.original_transaction_id)) moved.add(chain(row));
        } catch (error) {
          if (mode !== "live" || row.environment !== Environment.SANDBOX) throw error;
          if (!goneForGood(error)) {
            unchecked.add(chain(row));
            continue;
          }
          lapsed.add(chain(row));
          // Record it as lapsed so it isn't looked up again on every request.
          try {
            await db.apply({ p_environment: row.environment, p_original: row.original_transaction_id, p_owner: owner,
              p_product: row.product_id, p_active_until: null, p_checked_at: checkedAt });
          } catch { /* it stays excluded from this answer either way */ }
        }
      }
      if (stale.length) {
        rows = (await db.rows(filter)).filter(row => !moved.has(chain(row)) && !lapsed.has(chain(row)));
        const checked = rows.filter(row => !unchecked.has(chain(row)));
        if (unchecked.size && !bestEntitlement(checked).activeUntil) throw Error("Sandbox subscription unavailable");
        rows = checked;
      }
      ownedByAnotherAccount = moved.size > 0;
    }
    return result(200, { owner, ...bestEntitlement(rows), ...(ownedByAnotherAccount && { ownedByAnotherAccount: true }) });
  } catch {
    return result(503, { error: "Subscription verification is temporarily unavailable. Try again." });
  }
}
export const config = { path: "/api/pro-subscription" };
