// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Environment, Type } from "@apple/app-store-server-library";
import { PRO_MONTHLY } from "../../src/billing/products";
import subscription from "../functions/pro-subscription";
import notification from "../functions/pro-store-notifications";
import { appleStore, currentAppleStatus, storeDatabase, verifyAthlete } from "../functions/_store-subscription";
vi.mock("../functions/_store-subscription.js", async load => ({
  ...await load(), appleStore: vi.fn(), currentAppleStatus: vi.fn(), storeDatabase: vi.fn(), verifyAthlete: vi.fn(),
}));

const owner = "a02cd4bb-0000-4000-a000-000000000001";
const tx = { originalTransactionId: "101", appAccountToken: owner, bundleId: "com.ramimartinez.overtrained", environment: Environment.PRODUCTION,
  type: Type.AUTO_RENEWABLE_SUBSCRIPTION, productId: PRO_MONTHLY };
const request = (path, body) => new Request("https://example.test/api/" + path, {
  method: body ? "POST" : "GET", ...(body && { body: JSON.stringify(body) }),
});
let db, store;
beforeEach(() => {
  vi.stubEnv("PRO_BILLING_ENABLED", "true"); vi.stubEnv("PRO_SANDBOX_ATHLETES", "");
  verifyAthlete.mockResolvedValue(owner);
  db = { rows: vi.fn().mockResolvedValue([]), apply: vi.fn(), admitted: vi.fn().mockResolvedValue(true) };
  store = { environment: Environment.PRODUCTION, verifier: {
    verifyAndDecodeTransaction: vi.fn().mockResolvedValue(tx),
    verifyAndDecodeNotification: vi.fn().mockResolvedValue({ notificationType: "DID_RENEW", data: { signedTransactionInfo: "tx" } }),
  } };
  appleStore.mockReturnValue(store); storeDatabase.mockReturnValue(db); currentAppleStatus.mockResolvedValue({ p_owner: owner });
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe("subscription HTTP routes", () => {
  it("does not enable checkout for unauthenticated or unadmitted athletes or when switched off", async () => {
    verifyAthlete.mockResolvedValueOnce(null);
    expect((await subscription(request("pro-subscription"))).status).toBe(401);
    db.admitted.mockResolvedValue(false);
    expect((await subscription(request("pro-subscription"))).status).toBe(403);
    expect(db.rows).not.toHaveBeenCalled();
    vi.stubEnv("PRO_BILLING_ENABLED", "false");
    expect((await subscription(request("pro-subscription"))).status).toBe(503);
  });
  it("never grants a purchase on client fields or an invalid/foreign transaction", async () => {
    expect((await subscription(request("pro-subscription", { active: true, user_id: owner }))).status).toBe(400);
    store.verifier.verifyAndDecodeTransaction.mockRejectedValueOnce(Error("Bad signature"));
    expect((await subscription(request("pro-subscription", { transaction: "forged" }))).status).toBe(422);
    store.verifier.verifyAndDecodeTransaction.mockResolvedValueOnce({ ...tx, appAccountToken: null });
    expect((await subscription(request("pro-subscription", { transaction: "foreign" }))).status).toBe(403);
    expect(db.apply).not.toHaveBeenCalled();
  });
  it("compares Apple’s latest status before storing the purchase; GET cannot read a different athlete", async () => {
    const active_until = new Date(Date.now() + 100_000).toISOString();
    db.rows.mockResolvedValueOnce([]).mockResolvedValueOnce([{ product_id: PRO_MONTHLY, active_until }]);
    const response = await subscription(request("pro-subscription", { owner: "untrusted", transaction: "signed" }));
    expect(await response.json()).toEqual({ owner, activeUntil: active_until, productId: PRO_MONTHLY });
    expect(db.rows).toHaveBeenCalledWith({ user_id: "eq." + owner, environment: "eq.Production" });
    expect(currentAppleStatus).toHaveBeenCalledWith(store, owner, "101");
    expect(db.apply).toHaveBeenCalledWith({ p_owner: owner });
  });
  it("verifies notification signatures and ignores unknown subscriptions", async () => {
    const get = () => request("pro-store-notifications", { signedPayload: "notification" });
    store.verifier.verifyAndDecodeNotification.mockRejectedValueOnce(Error("Service unavailable"));
    expect((await notification(get())).status).toBe(503);
    expect(db.rows).not.toHaveBeenCalled();
    expect((await notification(get())).status).toBe(200);
    expect(db.apply).not.toHaveBeenCalled();
    db.rows.mockResolvedValue([{ user_id: owner }]);
    expect((await notification(get())).status).toBe(200);
    expect(currentAppleStatus).toHaveBeenCalledWith(store, owner, "101");
    expect(db.apply).toHaveBeenCalledOnce();
  });
});
