// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { rootCertificates } from "node:tls";
import { Environment, Status, Type } from "@apple/app-store-server-library";
import { OwnedElsewhere, appleStore, bestEntitlement, belongsTo, currentAppleStatus, environmentsFor, storeDatabase, verifyAthlete } from "../functions/_store-subscription";
import { PRO_MONTHLY } from "../../src/billing/products";

const owner = "a02cd4bb-0000-4000-a000-000000000001";
const bundleId = "com.ramimartinez.overtrained";
const expiresDate = Date.now() + 120_000;
const original = "10000000001";
const purchaseDate = Date.now() - 60_000;
const tx = { bundleId, appAccountToken: owner.toUpperCase(), productId: PRO_MONTHLY, originalTransactionId: original,
  type: Type.AUTO_RENEWABLE_SUBSCRIPTION, expiresDate, purchaseDate, environment: Environment.PRODUCTION };
function apple(status, change = {}, renewal = {}) {
  return { environment: Environment.PRODUCTION, api: { getAllSubscriptionStatuses: vi.fn(async () => ({
    data: [{ lastTransactions: [{ status, originalTransactionId: original, signedTransactionInfo: "tx", signedRenewalInfo: "renewal" }] }],
  })) }, verifier: {
    verifyAndDecodeTransaction: vi.fn(async () => ({ ...tx, ...change })),
    verifyAndDecodeRenewalInfo: vi.fn(async () => ({ originalTransactionId: original, gracePeriodExpiresDate: expiresDate + 99_000, ...renewal })),
  } };
}
describe("Apple-verified Pro access", () => {
  it("requires an actual ES256 private key before offering a first purchase", () => {
    const env = { APPLE_STORE_APP_ID: "123", APPLE_STORE_ISSUER_ID: "fixture-issuer", APPLE_STORE_KEY_ID: "fixture-key-id",
      APPLE_STORE_ROOTS_BASE64: new X509Certificate(rootCertificates[0]).raw.toString("base64") };
    const makeKey = curve => generateKeyPairSync("ec", { namedCurve: curve });
    const pem = key => key.export({ type: "pkcs8", format: "pem" });
    const good = makeKey("P-256");
    for (const bad of ["not-a-p8", pem(makeKey("P-384").privateKey), good.publicKey.export({ type: "spki", format: "pem" })]) {
      expect(() => appleStore(Environment.PRODUCTION, { ...env, APPLE_STORE_PRIVATE_KEY: bad })).toThrow();
    }
    for (const valid of [pem(good.privateKey), pem(good.privateKey).replaceAll("\n", "\\n")]) {
      expect(appleStore(Environment.PRODUCTION, { ...env, APPLE_STORE_PRIVATE_KEY: valid }).environment).toBe(Environment.PRODUCTION);
    }
  });
  it("binds every entitlement to the bundle, SKU, environment and authenticated athlete", () => {
    expect(belongsTo(tx, owner, Environment.PRODUCTION)).toBe(true);
    for (const delta of [{ appAccountToken: null }, { appAccountToken: owner.replace("0001", "0002") }, { bundleId: "test" },
      { type: Type.CONSUMABLE }, { productId: "another.subscription" }, { environment: Environment.SANDBOX }]) {
      expect(belongsTo({ ...tx, ...delta }, owner, Environment.PRODUCTION)).toBe(false);
    }
  });
  it("verifies live purchases in Production, then Sandbox; the TestFlight backend serves only listed testers", () => {
    for (const env of [{}, { PRO_SANDBOX_ATHLETES: owner }]) {
      expect(environmentsFor(owner, "live", env)).toEqual([Environment.PRODUCTION, Environment.SANDBOX]);
    }
    expect(environmentsFor(owner, "testflight", { PRO_SANDBOX_ATHLETES: "other, " + owner.toUpperCase() })).toEqual([Environment.SANDBOX]);
    expect(environmentsFor(owner, "testflight", {})).toEqual([]);
    expect(environmentsFor("not-a-uuid", "live", {})).toEqual([]);
    expect(environmentsFor(owner, null, { PRO_SANDBOX_ATHLETES: owner })).toEqual([]);
  });
  it("resolves present status with Apple before accepting even a verified purchase", async () => {
    const store = apple(Status.ACTIVE);
    expect(await currentAppleStatus(store, owner, original)).toMatchObject({ p_owner: owner, p_environment: Environment.PRODUCTION,
      p_active_until: new Date(expiresDate).toISOString(), p_purchased_at: new Date(purchaseDate).toISOString() });
    expect(store.api.getAllSubscriptionStatuses).toHaveBeenCalledWith(original);
    expect(store.verifier.verifyAndDecodeTransaction).toHaveBeenCalledWith("tx");
    for (const state of [Status.REVOKED, Status.EXPIRED, Status.BILLING_RETRY]) {
      expect((await currentAppleStatus(apple(state), owner, original)).p_active_until).toBeNull();
    }
    expect((await currentAppleStatus(apple(Status.ACTIVE, { revocationDate: Date.now() }), owner, original)).p_active_until).toBeNull();
    expect((await currentAppleStatus(apple(Status.ACTIVE, { isUpgraded: true }), owner, original)).p_active_until).toBeNull();
  });
  it("only extends grace through a verified renewal for this purchase chain", async () => {
    expect((await currentAppleStatus(apple(Status.BILLING_GRACE_PERIOD), owner, original)).p_active_until).toBe(new Date(expiresDate + 99_000).toISOString());
    expect((await currentAppleStatus(apple(Status.BILLING_GRACE_PERIOD, {}, { originalTransactionId: "16" }), owner, original)).p_active_until).toBeNull();
  });
  it("fails closed on bad signatures, mismatched chains or athlete changes", async () => {
    const store = apple(Status.ACTIVE);
    store.verifier.verifyAndDecodeTransaction.mockRejectedValue(new Error("Signature"));
    await expect(currentAppleStatus(store, owner, original)).rejects.toThrow();
    await expect(currentAppleStatus(apple(Status.ACTIVE), owner, "wrong")).rejects.toThrow();
    await expect(currentAppleStatus(apple(Status.ACTIVE, { appAccountToken: null }), owner, original)).rejects.toThrow();
    await expect(currentAppleStatus(apple(Status.ACTIVE, { productId: "another.subscription" }), owner, original)).rejects.not.toBeInstanceOf(OwnedElsewhere);
  });
  it("reports the athlete Apple's newest transaction names when it isn't the caller", async () => {
    const other = owner.replace("0001", "0002");
    const moved = await currentAppleStatus(apple(Status.ACTIVE, { appAccountToken: other }), owner, original).catch(error => error);
    expect(moved).toBeInstanceOf(OwnedElsewhere);
    expect(moved.state).toMatchObject({ p_owner: other, p_original: original, p_active_until: new Date(expiresDate).toISOString(),
      p_purchased_at: new Date(purchaseDate).toISOString() });
    const unnamed = await currentAppleStatus(apple(Status.ACTIVE, { appAccountToken: null }), owner, original).catch(error => error);
    expect(unnamed).toBeInstanceOf(OwnedElsewhere);
    expect(unnamed.state).toBeNull();
  });
  it("can expire or refund an entitlement while allowing a separate active subscription", () => {
    const active = { active_until: new Date(expiresDate).toISOString(), product_id: PRO_MONTHLY };
    expect(bestEntitlement([{ ...active, active_until: null }, active]).productId).toBe(PRO_MONTHLY);
    expect(bestEntitlement([active], expiresDate).activeUntil).toBeNull();
  });
});

it("sends staging authentication and billing records only to its dedicated project and keys", async () => {
  const env = { SUPABASE_URL: "https://live.example", SUPABASE_ANON_KEY: "live-anon", SUPABASE_SERVICE_ROLE_KEY: "live-service",
    TESTFLIGHT_SUPABASE_ANON_KEY: "stage-anon", TESTFLIGHT_SUPABASE_SERVICE_ROLE_KEY: "stage-service" };
  const network = vi.spyOn(globalThis, "fetch").mockImplementation(async arg => {
    const path = new URL(arg).pathname;
    if (path === "/auth/v1/user") return Response.json({ id: owner });
    if (path === "/rest/v1/profiles") return Response.json([{ id: owner }]);
    return Response.json([]);
  });
  const req = new Request("https://store-sandbox--0vertrained.netlify.app/api/pro-subscription", { headers: { authorization: "Bearer stage-session" } });
  try {
    expect(await verifyAthlete(req, "testflight", env)).toBe(owner);
    const db = storeDatabase("testflight", env);
    expect(await db.admitted(owner)).toBe(true);
    await db.rows({ user_id: "eq." + owner });
    await db.apply({ p_environment: Environment.SANDBOX });
    expect(network).toHaveBeenCalledTimes(4);
    for (const [input, init] of network.mock.calls) {
      const url = new URL(input);
      expect(url.origin).toBe("https://vyjqlneyiyqaqctpfmfe.supabase.co");
      if (url.pathname === "/auth/v1/user") expect(init.headers).toEqual({ authorization: "Bearer stage-session", apikey: "stage-anon" });
      else expect(init.headers).toMatchObject({ authorization: "Bearer stage-service", apikey: "stage-service" });
    }
    network.mockClear();
    delete env.TESTFLIGHT_SUPABASE_ANON_KEY;
    delete env.TESTFLIGHT_SUPABASE_SERVICE_ROLE_KEY;
    await expect(verifyAthlete(req, "testflight", env)).rejects.toThrow();
    expect(() => storeDatabase("testflight", env)).toThrow();
    expect(network).not.toHaveBeenCalled();
  } finally { network.mockRestore(); }
});
