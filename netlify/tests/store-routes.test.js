// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Environment, Type } from "@apple/app-store-server-library";
import { PRO_MONTHLY } from "../../src/billing/products";
import subscriptionRoute from "../functions/pro-subscription";
import notificationRoute from "../functions/pro-store-notifications";
import { appleStore, currentAppleStatus, storeDatabase, verifyAthlete } from "../functions/_store-subscription";
vi.mock("../functions/_store-subscription.js", async load => ({
  ...await load(), appleStore: vi.fn(), currentAppleStatus: vi.fn(), storeDatabase: vi.fn(), verifyAthlete: vi.fn(),
}));

const owner = "a02cd4bb-0000-4000-a000-000000000001";
const tx = { originalTransactionId: "101", appAccountToken: owner, bundleId: "com.ramimartinez.overtrained", environment: Environment.PRODUCTION,
  type: Type.AUTO_RENEWABLE_SUBSCRIPTION, productId: PRO_MONTHLY };
const publicOrigin = "https://0vertrained.netlify.app";
const sandboxOrigin = "https://store-sandbox--0vertrained.netlify.app";
const publicContext = { deploy: { context: "production" } };
const branchContext = { deploy: { context: "branch-deploy" } };
const subscription = (req, context = publicContext) => subscriptionRoute(req, context);
const notification = (req, context = publicContext) => notificationRoute(req, context);
const request = (path, body, origin = publicOrigin) => new Request(origin + "/api/" + path, {
  method: body ? "POST" : "GET", ...(body && { body: JSON.stringify(body) }),
});
let db, store;
beforeEach(() => {
  vi.stubEnv("PRO_BILLING_ENABLED", "true"); vi.stubEnv("PRO_SANDBOX_ATHLETES", "");
  vi.stubEnv("PRO_TESTFLIGHT_ENABLED", "false");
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

describe("internal TestFlight backend", () => {
  const stagingSubscription = body => subscription(request("pro-subscription", body, sandboxOrigin), branchContext);
  const post = (query = "?environment=sandbox") => notification(request("pro-store-notifications" + query, { signedPayload: "signed" }, sandboxOrigin), branchContext);
  beforeEach(() => {
    vi.stubEnv("PRO_BILLING_ENABLED", "false");
    vi.stubEnv("PRO_TESTFLIGHT_ENABLED", "true");
    vi.stubEnv("SUPABASE_URL", "https://bvknpdayviaxwgcayggj.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-live-role");
    vi.stubEnv("SUPABASE_ANON_KEY", "fixture-live-anon");
    vi.stubEnv("TESTFLIGHT_SUPABASE_SERVICE_ROLE_KEY", "fixture-staging-role");
    vi.stubEnv("TESTFLIGHT_SUPABASE_ANON_KEY", "fixture-staging-anon");
    vi.stubEnv("PRO_SANDBOX_ATHLETES", owner);
    store.environment = Environment.SANDBOX;
    store.verifier.verifyAndDecodeTransaction.mockResolvedValue({ ...tx, environment: Environment.SANDBOX });
  });
  it("resolves both first purchases and restores against Apple Sandbox, and only for admitted testers", async () => {
    expect((await stagingSubscription()).status).toBe(200);
    expect((await stagingSubscription({ transaction: "signed" })).status).toBe(200);
    expect(appleStore.mock.calls.map(([environment]) => environment)).toEqual([Environment.SANDBOX, Environment.SANDBOX]);
    expect(db.rows).toHaveBeenCalledWith({ user_id: "eq." + owner, environment: "eq.Sandbox" });
    expect(db.apply).toHaveBeenCalledOnce();
    store.verifier.verifyAndDecodeTransaction.mockResolvedValueOnce(tx);
    expect((await stagingSubscription({ transaction: "production-transaction" })).status).toBe(403);
    expect(db.apply).toHaveBeenCalledOnce();
    appleStore.mockClear(); db.rows.mockClear(); db.admitted.mockClear();
    vi.stubEnv("PRO_SANDBOX_ATHLETES", "");
    expect((await stagingSubscription()).status).toBe(403);
    expect(db.admitted).not.toHaveBeenCalled();
    vi.stubEnv("PRO_SANDBOX_ATHLETES", owner);
    db.admitted.mockResolvedValue(false);
    expect((await stagingSubscription()).status).toBe(403);
    expect(appleStore).not.toHaveBeenCalled(); expect(db.rows).not.toHaveBeenCalled();
  });

  it("rejects a live notification at staging before verifying it and ignores unenrolled or unadmitted accounts", async () => {
    for (const query of ["", "?environment=production", "?environment=unexpected"]) expect((await post(query)).status).toBe(403);
    expect(appleStore).not.toHaveBeenCalled();
    db.rows.mockResolvedValue([{ user_id: owner }]);
    expect((await post()).status).toBe(200);
    expect(db.admitted).toHaveBeenCalledWith(owner);
    expect(db.apply).toHaveBeenCalledOnce();
    db.rows.mockClear(); db.apply.mockClear();
    vi.stubEnv("PRO_SANDBOX_ATHLETES", "");
    expect((await post()).status).toBe(200);
    vi.stubEnv("PRO_SANDBOX_ATHLETES", owner);
    db.admitted.mockResolvedValue(false);
    expect((await post()).status).toBe(200);
    expect(db.rows).not.toHaveBeenCalled(); expect(db.apply).not.toHaveBeenCalled();
    expect(appleStore.mock.calls.every(([environment]) => environment === Environment.SANDBOX)).toBe(true);
  });

  it("fails closed on live, ios, alias and preview origins and mismatched deploy contexts", async () => {
    for (const [origin, context] of [
      [publicOrigin, publicContext], ["https://ios--0vertrained.netlify.app", branchContext],
      ["https://unique--0vertrained.netlify.app", branchContext], [sandboxOrigin, publicContext],
      [sandboxOrigin, { deploy: { context: "deploy-preview" } }], [sandboxOrigin, {}],
    ]) {
      expect((await subscription(request("pro-subscription", null, origin), context)).status).toBe(503);
      expect((await notification(request("pro-store-notifications?environment=sandbox", { signedPayload: "signed" }, origin), context)).status).toBe(503);
    }
    expect(verifyAthlete).not.toHaveBeenCalled(); expect(appleStore).not.toHaveBeenCalled();
  });

  it.each([
    { PRO_TESTFLIGHT_ENABLED: "false" }, { PRO_BILLING_ENABLED: "true" },
    { TESTFLIGHT_SUPABASE_ANON_KEY: "" }, { TESTFLIGHT_SUPABASE_SERVICE_ROLE_KEY: "" },
  ])("rejects incomplete or production staging configuration before authentication and database access", async settings => {
    for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
    expect((await stagingSubscription()).status).toBe(503); expect((await post()).status).toBe(503);
    expect(verifyAthlete).not.toHaveBeenCalled(); expect(storeDatabase).not.toHaveBeenCalled(); expect(appleStore).not.toHaveBeenCalled();
  });
});
