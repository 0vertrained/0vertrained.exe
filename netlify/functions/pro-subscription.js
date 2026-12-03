import { APIError, APIException, Environment, VerificationException, VerificationStatus } from "@apple/app-store-server-library";
import { appleStore, belongsTo, bestEntitlement, billingMode, environmentsFor, result, storeDatabase, verifyAthlete } from "./_store-subscription.js";
import { reconcile } from "./_store-reconcile.js";

const OWNED_ELSEWHERE = "This App Store subscription belongs to another 0VERTRAINED account.";
const chain = row => row.environment + ":" + row.original_transaction_id;

// Whether a failed lookup of a stale Sandbox row is Apple's explicit answer
// that its purchase chain is gone, so the row may be recorded as lapsed. Only
// these answers say so: Apple lists this athlete's subscriptions without the
// chain ("Transaction not found in subscription group"), the chain Apple
// returns isn't this app's Pro subscription ("Purchase ownership mismatch"),
// or Apple's API answers with an error code saying the transaction or its
// account doesn't exist (GONE_CODES). ACCOUNT_NOT_FOUND is among them on
// purpose: it is Apple's documented answer for this lookup when it can't find
// the purchaser's App Store account (a deleted Sandbox tester, say), Apple
// sends a separate retryable code when a retry could help, and nothing in our
// setup causes it. Kept as transient, it would fail every request for that
// athlete for good.
//
// Everything else leaves the row as it was: a network failure, a 429 or 5xx,
// the 404s Apple says to retry, APP_NOT_FOUND and INVALID_APP_IDENTIFIER (our
// own app setup), a 401 or 403 (Apple refused our App Store key), a 4xx
// without an error code (an error page from Apple's edge), a database error,
// and every VerificationException. What is verified here is Apple's own API
// answer, fetched with our key, so a failed verification is about our roots,
// bundle or environment settings, the clock or the OCSP network, never about
// the purchase. (A POST verifies the transaction the app sent, and answers 422
// when that fails.) A row recorded as lapsed is asked about again 15 minutes
// later, so a wrong lapse corrects itself.
const GONE = new Set(["Transaction not found in subscription group", "Purchase ownership mismatch"]);
const GONE_CODES = new Set([APIError.TRANSACTION_ID_NOT_FOUND, APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND,
  APIError.INVALID_TRANSACTION_ID, APIError.INVALID_ORIGINAL_TRANSACTION_ID, APIError.ACCOUNT_NOT_FOUND]);
function goneForGood(error) {
  if (error instanceof APIException) return GONE_CODES.has(error.apiError);
  if (error instanceof VerificationException) return false;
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
