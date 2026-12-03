// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { APIError, APIException, AppStoreServerAPIClient, Environment, Type, VerificationException, VerificationStatus } from "@apple/app-store-server-library";
import { PRO_MONTHLY } from "../../src/billing/products";
import subscriptionRoute from "../functions/pro-subscription";
import notificationRoute from "../functions/pro-store-notifications";
import { OwnedElsewhere, appleStore, currentAppleStatus, storeDatabase, verifyAthlete } from "../functions/_store-subscription";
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
    expect(db.rows).toHaveBeenCalledWith({ user_id: "eq." + owner });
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

describe("App Review and TestFlight purchases on the live backend", () => {
  const wrongEnvironment = () => new VerificationException(VerificationStatus.INVALID_ENVIRONMENT);
  let sandbox;
  beforeEach(() => {
    sandbox = { environment: Environment.SANDBOX, verifier: { verifyAndDecodeTransaction: vi.fn().mockResolvedValue({ ...tx, environment: Environment.SANDBOX }) } };
    appleStore.mockImplementation(environment => environment === Environment.SANDBOX ? sandbox : store);
  });

  it("verifies in Production and retries a Sandbox transaction with the Sandbox verifier for any athlete", async () => {
    store.verifier.verifyAndDecodeTransaction.mockRejectedValue(wrongEnvironment());
    const active_until = new Date(Date.now() + 100_000).toISOString();
    db.rows.mockResolvedValueOnce([]).mockResolvedValueOnce([{ environment: "Sandbox", product_id: PRO_MONTHLY, active_until }]);
    const response = await subscription(request("pro-subscription", { transaction: "review-purchase" }));
    expect(await response.json()).toEqual({ owner, activeUntil: active_until, productId: PRO_MONTHLY });
    expect(appleStore.mock.calls.map(([environment]) => environment)).toEqual([Environment.PRODUCTION, Environment.SANDBOX]);
    expect(sandbox.verifier.verifyAndDecodeTransaction).toHaveBeenCalledWith("review-purchase");
    expect(currentAppleStatus).toHaveBeenCalledWith(sandbox, owner, "101");
  });

  it("does not retry in Sandbox after any other verification failure", async () => {
    store.verifier.verifyAndDecodeTransaction.mockRejectedValue(new VerificationException(VerificationStatus.VERIFICATION_FAILURE));
    expect((await subscription(request("pro-subscription", { transaction: "forged" }))).status).toBe(422);
    store.verifier.verifyAndDecodeTransaction.mockRejectedValue(wrongEnvironment());
    sandbox.verifier.verifyAndDecodeTransaction.mockRejectedValue(wrongEnvironment());
    expect((await subscription(request("pro-subscription", { transaction: "xcode" }))).status).toBe(422);
    expect(sandbox.verifier.verifyAndDecodeTransaction).toHaveBeenCalledOnce();
    expect(db.apply).not.toHaveBeenCalled();
  });

  it("queries Apple for each stale row in that row's own environment", async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    db.rows.mockResolvedValue([
      { environment: "Production", original_transaction_id: "1", checked_at: old },
      { environment: "Sandbox", original_transaction_id: "2", checked_at: old },
    ]);
    expect((await subscription(request("pro-subscription"))).status).toBe(200);
    expect(currentAppleStatus.mock.calls).toEqual([[store, owner, "1"], [sandbox, owner, "2"]]);
  });

  it("keeps a Production subscription when Apple no longer answers for a stale Sandbox row, without crediting that row", async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const production = new Date(Date.now() + 100_000).toISOString();
    const later = new Date(Date.now() + 900_000).toISOString();
    const stored = [
      { environment: "Production", original_transaction_id: "1", product_id: PRO_MONTHLY, active_until: production, checked_at: old },
      { environment: "Sandbox", original_transaction_id: "2", product_id: PRO_MONTHLY, active_until: later, checked_at: old },
    ];
    db.rows.mockResolvedValue(stored);
    currentAppleStatus.mockImplementation(async (from, _owner, original) => {
      if (from === sandbox) throw Error("Transaction not found in subscription group");
      return { p_owner: owner, p_original: original };
    });
    const response = await subscription(request("pro-subscription"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, activeUntil: production, productId: PRO_MONTHLY });
    // The Sandbox row is recorded as lapsed with a fresh check, so it isn't retried on every request.
    expect(db.apply).toHaveBeenCalledWith(expect.objectContaining({
      p_environment: "Sandbox", p_original: "2", p_owner: owner, p_product: PRO_MONTHLY, p_active_until: null,
    }));
    expect(Date.parse(db.apply.mock.calls.at(-1)[0].p_checked_at)).toBeGreaterThan(Date.parse(old));
  });

  it("drops a Sandbox row Apple no longer answers for even when recording it fails", async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    db.rows.mockResolvedValue([{ environment: "Sandbox", original_transaction_id: "2", product_id: PRO_MONTHLY,
      active_until: new Date(Date.now() + 900_000).toISOString(), checked_at: old }]);
    currentAppleStatus.mockRejectedValue(Error("Transaction not found in subscription group"));
    db.apply.mockRejectedValue(Error("Could not store subscription"));
    const response = await subscription(request("pro-subscription"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, activeUntil: null, productId: null });
  });

  // An App Review or TestFlight subscription that is still active.
  const activeSandbox = () => ({ environment: "Sandbox", original_transaction_id: "2", product_id: PRO_MONTHLY,
    active_until: new Date(Date.now() + 900_000).toISOString(), checked_at: new Date(Date.now() - 3_600_000).toISOString() });
  const lapses = () => db.apply.mock.calls.filter(([state]) => state.p_active_until === null);

  it.each([
    ["Apple's 5xx", () => new APIException(503)],
    ["Apple's 429", () => new APIException(429)],
    ["Apple refusing our App Store key (401)", () => new APIException(401)],
    ["Apple refusing our App Store key (403)", () => new APIException(403)],
    // Apple says to retry these 404s.
    ["Apple's retryable account-not-found 404", () => new APIException(404, APIError.ACCOUNT_NOT_FOUND_RETRYABLE)],
    ["Apple's retryable app-not-found 404", () => new APIException(404, APIError.APP_NOT_FOUND_RETRYABLE)],
    ["Apple's retryable transaction-not-found 404", () => new APIException(404, APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND_RETRYABLE)],
    // Our own app setup, not the purchase.
    ["Apple not finding our app (404)", () => new APIException(404, APIError.APP_NOT_FOUND)],
    ["Apple refusing our bundle identifier (400)", () => new APIException(400, APIError.INVALID_APP_IDENTIFIER)],
    // No error code says what went wrong, for example an error page from Apple's edge.
    ["a 404 without an error code", () => new APIException(404)],
    ["a 400 without an error code", () => new APIException(400)],
    // What is verified here is Apple's own API answer, so a failure is about
    // our roots, bundle or environment settings, the clock or the OCSP network.
    ["a retryable verification failure", () => new VerificationException(VerificationStatus.RETRYABLE_VERIFICATION_FAILURE)],
    ["a failed verification", () => new VerificationException(VerificationStatus.VERIFICATION_FAILURE)],
    ["a certificate failing its checks", () => new VerificationException(VerificationStatus.INVALID_CERTIFICATE)],
    ["a certificate chain of the wrong length", () => new VerificationException(VerificationStatus.INVALID_CHAIN_LENGTH)],
    ["a verifier failure", () => new VerificationException(VerificationStatus.FAILURE)],
    ["a verifier set for the wrong environment", () => new VerificationException(VerificationStatus.INVALID_ENVIRONMENT)],
    ["a verifier set for the wrong app", () => new VerificationException(VerificationStatus.INVALID_APP_IDENTIFIER)],
    ["a network failure", () => new TypeError("fetch failed")],
    ["a database error", () => Error("Could not store subscription")],
  ])("keeps an active Sandbox subscription through %s, failing the request instead of lapsing it", async (_name, failure) => {
    db.rows.mockResolvedValue([activeSandbox()]);
    currentAppleStatus.mockRejectedValue(failure());
    expect((await subscription(request("pro-subscription"))).status).toBe(503);
    expect(lapses()).toEqual([]);
  });

  it("keeps it through a retryable 404 as Apple's own API client reports one", async () => {
    const { currentAppleStatus: askApple } = await vi.importActual("../functions/_store-subscription.js");
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" });
    sandbox.api = new AppStoreServerAPIClient(key, "KEY1234567", "issuer", tx.bundleId, Environment.SANDBOX);
    sandbox.api.makeFetchRequest = vi.fn(async () => Response.json({ errorCode: 4040002, errorMessage: "Account not found. Please try again." }, { status: 404 }));
    currentAppleStatus.mockImplementation(askApple);
    db.rows.mockResolvedValue([activeSandbox()]);
    expect((await subscription(request("pro-subscription"))).status).toBe(503);
    expect(sandbox.api.makeFetchRequest).toHaveBeenCalledOnce();
    expect(lapses()).toEqual([]);
  });

  it("answers from a checked row when a Sandbox row can't be checked this time, and leaves that row as it was", async () => {
    const production = new Date(Date.now() + 100_000).toISOString();
    db.rows.mockResolvedValue([
      { environment: "Production", original_transaction_id: "1", product_id: PRO_MONTHLY, active_until: production, checked_at: new Date().toISOString() },
      activeSandbox(),
    ]);
    currentAppleStatus.mockRejectedValue(new APIException(500));
    const response = await subscription(request("pro-subscription"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, activeUntil: production, productId: PRO_MONTHLY });
    expect(currentAppleStatus).toHaveBeenCalledOnce();
    expect(db.apply).not.toHaveBeenCalled();
  });

  it.each([
    ["Apple answering without this chain", () => Error("Transaction not found in subscription group")],
    ["Purchase ownership mismatch", () => Error("Purchase ownership mismatch")],
    ["Apple's transaction-not-found 404", () => new APIException(404, APIError.TRANSACTION_ID_NOT_FOUND)],
    ["Apple's original-transaction-not-found 404", () => new APIException(404, APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND)],
    ["Apple's account-not-found 404", () => new APIException(404, APIError.ACCOUNT_NOT_FOUND)],
    ["Apple's invalid-transaction 400", () => new APIException(400, APIError.INVALID_TRANSACTION_ID)],
    ["Apple's invalid-original-transaction 400", () => new APIException(400, APIError.INVALID_ORIGINAL_TRANSACTION_ID)],
  ])("records a Sandbox row as lapsed after %s", async (_name, failure) => {
    db.rows.mockResolvedValue([activeSandbox()]);
    currentAppleStatus.mockRejectedValue(failure());
    const response = await subscription(request("pro-subscription"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, activeUntil: null, productId: null });
    expect(lapses()).toEqual([[expect.objectContaining({ p_environment: "Sandbox", p_original: "2", p_active_until: null })]]);
  });

  it("still fails closed when a stale Production row can't be checked", async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    db.rows.mockResolvedValue([
      { environment: "Sandbox", original_transaction_id: "2", product_id: PRO_MONTHLY, checked_at: old },
      { environment: "Production", original_transaction_id: "1", product_id: PRO_MONTHLY, checked_at: old },
    ]);
    currentAppleStatus.mockRejectedValue(Error("Apple unavailable"));
    expect((await subscription(request("pro-subscription"))).status).toBe(503);
  });
});

describe("one Apple Account on two athlete accounts", () => {
  const other = owner.replace("0001", "0002");
  const old = () => new Date(Date.now() - 3_600_000).toISOString();
  const soon = () => new Date(Date.now() + 100_000).toISOString();

  it("says when a purchase belongs to another account instead of crediting it", async () => {
    store.verifier.verifyAndDecodeTransaction.mockResolvedValueOnce({ ...tx, appAccountToken: other.toUpperCase() });
    const response = await subscription(request("pro-subscription", { transaction: "theirs" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ ownedByAnotherAccount: true });
    store.verifier.verifyAndDecodeTransaction.mockResolvedValueOnce({ ...tx, productId: "another.subscription" });
    expect(await (await subscription(request("pro-subscription", { transaction: "other-product" }))).json()).not.toHaveProperty("ownedByAnotherAccount");
    expect(db.apply).not.toHaveBeenCalled();
  });

  it("drops a row Apple now credits to another athlete, hands it over, and keeps the caller's other rows", async () => {
    const until = soon();
    const rows = [
      { environment: "Production", original_transaction_id: "101", product_id: PRO_MONTHLY, active_until: soon(), checked_at: old() },
      { environment: "Production", original_transaction_id: "202", product_id: PRO_MONTHLY, active_until: until, checked_at: old() },
    ];
    db.rows.mockResolvedValue(rows);
    const handover = { p_owner: other, p_original: "101", p_purchased_at: new Date().toISOString() };
    currentAppleStatus.mockImplementation(async (_store, _owner, original) => {
      if (original === "101") throw new OwnedElsewhere(handover);
      return { p_owner: owner, p_original: original };
    });
    const response = await subscription(request("pro-subscription"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, activeUntil: until, productId: PRO_MONTHLY, ownedByAnotherAccount: true });
    expect(db.admitted).toHaveBeenCalledWith(other);
    expect(db.apply.mock.calls).toEqual([[handover], [{ p_owner: owner, p_original: "202" }]]);
  });

  it("keeps a moved row from the caller even when its new owner has no account here", async () => {
    db.rows.mockResolvedValue([{ environment: "Production", original_transaction_id: "101", product_id: PRO_MONTHLY, active_until: soon(), checked_at: old() }]);
    db.admitted.mockImplementation(async athlete => athlete === owner);
    currentAppleStatus.mockRejectedValue(new OwnedElsewhere({ p_owner: other }));
    expect(await (await subscription(request("pro-subscription"))).json()).toEqual({ owner, activeUntil: null, productId: null, ownedByAnotherAccount: true });
    expect(db.apply).not.toHaveBeenCalled();
  });

  it("answers a replayed purchase that another athlete has since taken over", async () => {
    currentAppleStatus.mockRejectedValue(new OwnedElsewhere({ p_owner: other }));
    const response = await subscription(request("pro-subscription", { transaction: "older" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ owner, activeUntil: null, productId: null, ownedByAnotherAccount: true });
  });

  it("still fails the request when Apple can't be reached", async () => {
    db.rows.mockResolvedValue([{ environment: "Production", original_transaction_id: "101", checked_at: old() }]);
    currentAppleStatus.mockRejectedValue(new Error("Apple unavailable"));
    expect((await subscription(request("pro-subscription"))).status).toBe(503);
  });

  it("moves a chain claimed by another athlete when a notification names an admitted account", async () => {
    const post = () => notification(request("pro-store-notifications", { signedPayload: "notification" }));
    db.rows.mockResolvedValue([{ user_id: other }]);
    db.admitted.mockResolvedValueOnce(false);
    expect((await post()).status).toBe(200);
    expect(db.rows).toHaveBeenCalledWith({ original_transaction_id: "eq.101", environment: "eq.Production" });
    expect(currentAppleStatus).not.toHaveBeenCalled();
    expect((await post()).status).toBe(200);
    expect(currentAppleStatus).toHaveBeenCalledWith(store, owner, "101");
    expect(db.apply).toHaveBeenCalledWith({ p_owner: owner });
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

  it("fails closed when Apple Sandbox can't be reached, since Sandbox is this backend's only store", async () => {
    db.rows.mockResolvedValue([{ environment: "Sandbox", original_transaction_id: "2", product_id: PRO_MONTHLY,
      active_until: new Date(Date.now() + 900_000).toISOString(), checked_at: new Date(Date.now() - 3_600_000).toISOString() }]);
    currentAppleStatus.mockRejectedValue(Error("Sandbox unavailable"));
    expect((await stagingSubscription()).status).toBe(503);
    expect(db.apply).not.toHaveBeenCalled();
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
