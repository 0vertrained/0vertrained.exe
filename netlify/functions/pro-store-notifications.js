import { Environment, VerificationException, VerificationStatus } from "@apple/app-store-server-library";
import { appleStore, belongsTo, billingMode, currentAppleStatus, environmentFor, result, storeDatabase } from "./_store-subscription.js";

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
    if (!belongsTo(tx, owner, environment) || environmentFor(owner, mode) !== environment) return result(200, {});
    const db = storeDatabase(mode);
    if (mode === "testflight" && !await db.admitted(owner)) return result(200, {});
    const claimed = await db.rows({ original_transaction_id: "eq." + tx.originalTransactionId, environment: "eq." + environment, user_id: "eq." + owner });
    // Claims read the latest status from Apple, so a notification arriving
    // before first purchase confirmation or after account deletion is harmless.
    if (claimed.length) await db.apply(await currentAppleStatus(store, owner, tx.originalTransactionId));
    return result(200, {});
  } catch (error) {
    if (error instanceof VerificationException && error.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE) return result(400, {});
    // A temporary certificate, Apple API, or database failure needs Apple to retry.
    return result(503, {});
  }
}
export const config = { path: "/api/pro-store-notifications" };
