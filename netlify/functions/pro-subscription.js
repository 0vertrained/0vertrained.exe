import { appleStore, belongsTo, bestEntitlement, billingMode, currentAppleStatus, environmentFor, result, storeDatabase, verifyAthlete } from "./_store-subscription.js";

export default async function subscription(req, context) {
  if (!["GET", "POST"].includes(req.method)) return result(405, { error: "Use GET or POST." });
  const mode = billingMode(req, context);
  if (!mode) return result(503, { error: "Purchases are not open." });
  try {
    const owner = await verifyAthlete(req, mode);
    if (!owner) return result(401, { error: "Sign in to manage a subscription." });
    const environment = environmentFor(owner, mode);
    if (!environment) return result(403, { error: "This athlete is not enrolled for purchase testing." });
    const db = storeDatabase(mode);
    if (!await db.admitted(owner)) return result(403, { error: "Finish account admission before purchasing." });
    const store = appleStore(environment);
    const filter = { user_id: "eq." + owner, environment: "eq." + environment };
    let rows = await db.rows(filter);
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (typeof body.transaction !== "string" || body.transaction.length > 64_000) return result(400, { error: "Missing Apple transaction." });
      // Check the original signature, product and account before using a client-supplied purchase.
      let transaction;
      try { transaction = await store.verifier.verifyAndDecodeTransaction(body.transaction); }
      catch { return result(422, { error: "Apple could not verify this transaction for this storefront. Please retry or contact support." }); }
      if (!belongsTo(transaction, owner, environment)) return result(403, { error: "This purchase belongs to another athlete or product." });
      await db.apply(await currentAppleStatus(store, owner, transaction.originalTransactionId));
      rows = await db.rows(filter);
    } else {
      // Notifications normally keep this current. Reconcile missed notifications
      // after returning to the app, including expired rows that may have renewed.
      const stale = rows.filter(row => Date.now() - Date.parse(row.checked_at) >= 15 * 60_000);
      for (const row of stale) await db.apply(await currentAppleStatus(store, owner, row.original_transaction_id));
      if (stale.length) rows = await db.rows(filter);
    }
    return result(200, { owner, ...bestEntitlement(rows) });
  } catch {
    return result(503, { error: "Subscription verification is temporarily unavailable. Try again." });
  }
}
export const config = { path: "/api/pro-subscription" };
