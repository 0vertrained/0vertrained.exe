import { Environment, VerificationException, VerificationStatus } from "@apple/app-store-server-library";
import { appleStore, belongsTo, billingMode, environmentsFor, result, storeDatabase } from "./_store-subscription.js";
import { reconcile } from "./_store-reconcile.js";

export default async function notification(req, context) {
  if (req.method !== "POST") return result(405, {});
  const environment = new URL(req.url).searchParams.get("environment") === "sandbox" ? Environment.SANDBOX : Environment.PRODUCTION;
  const mode = billingMode(req, context);
  if (!mode) return result(503, {});
  if (mode === "testflight" && environment !== Environment.SANDBOX) return result(403, {});
  try {
    const store = appleStore(environment);
    const payload = (await req.json().catch(() => ({}))).signedPayload;
    if (typeof payload !== "string" || payload.length > 160_000) return result(400, {});
    const envelope = await store.verifier.verifyAndDecodeNotification(payload);
    if (envelope.notificationType === "TEST" || !envelope.data?.signedTransactionInfo) return result(200, {});
    const tx = await store.verifier.verifyAndDecodeTransaction(envelope.data.signedTransactionInfo);
    const owner = tx.appAccountToken?.toLowerCase();
    if (!belongsTo(tx, owner, environment) || !environmentsFor(owner, mode).includes(environment)) return result(200, {});
    const db = storeDatabase(mode);
    if (mode === "testflight" && !await db.admitted(owner)) return result(200, {});
    const claimed = await db.rows({ original_transaction_id: "eq." + tx.originalTransactionId, environment: "eq." + environment });
    // Claims read the latest status from Apple, so a notification arriving
    // before first purchase confirmation or after account deletion is harmless.
    // A chain another athlete claimed moves only to an admitted account, and
    // only when Apple's newest transaction names it.
    if (claimed.length && (claimed.some(row => row.user_id === owner) || await db.admitted(owner))) {
      await reconcile(store, db, owner, tx.originalTransactionId);
    }
    return result(200, {});
  } catch (error) {
    if (error instanceof VerificationException && error.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE) return result(400, {});
    // A temporary certificate, Apple API, or database failure needs Apple to retry.
    return result(503, {});
  }
}
export const config = { path: "/api/pro-store-notifications" };
