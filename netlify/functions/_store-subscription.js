import { AppStoreServerAPIClient, Environment, SignedDataVerifier, Status, Type } from "@apple/app-store-server-library";
import { Buffer } from "node:buffer";
import { createPrivateKey } from "node:crypto";
import { PRO_PRODUCTS } from "../../src/billing/products.js";
import { hasProfile } from "./_profile.js";

export const result = (status, body) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const testflightDatabase = "https://vyjqlneyiyqaqctpfmfe.supabase.co";

// Branch deploys can inherit site-wide variables. Pin both the request origin
// and Netlify's deploy context before authenticating or opening a database.
export function billingMode(request, context, env = process.env) {
  const origin = new URL(request.url).origin;
  if (origin === "https://store-sandbox--0vertrained.netlify.app") {
    if (context?.deploy?.context !== "branch-deploy" || env.PRO_TESTFLIGHT_ENABLED !== "true" ||
        env.PRO_BILLING_ENABLED === "true" || !env.TESTFLIGHT_SUPABASE_ANON_KEY || !env.TESTFLIGHT_SUPABASE_SERVICE_ROLE_KEY) return null;
    return "testflight";
  }
  if (origin === "https://0vertrained.netlify.app" && context?.deploy?.context === "production" &&
      env.PRO_BILLING_ENABLED === "true" && env.PRO_TESTFLIGHT_ENABLED !== "true") return "live";
  return null;
}

// The App Store environments an athlete's purchases may come from, in the
// order to verify them. Live checkout tries Production first and falls back
// to Sandbox, which is how App Review and TestFlight purchase; Sandbox
// subscriptions lapse within hours. The internal TestFlight backend serves
// only the athletes listed in PRO_SANDBOX_ATHLETES, in Sandbox.
export function environmentsFor(owner, mode, env = process.env) {
  if (typeof owner !== "string" || !uuid.test(owner)) return [];
  if (mode === "live") return [Environment.PRODUCTION, Environment.SANDBOX];
  const testers = (env.PRO_SANDBOX_ATHLETES || "").toLowerCase().split(",").map(value => value.trim());
  return mode === "testflight" && testers.includes(owner.toLowerCase()) ? [Environment.SANDBOX] : [];
}

// Configure two App Store notification URLs, one per environment. The router
// chooses a pinned verifier; neither a claim nor a notification chooses its trust roots.
export function appleStore(environment, env = process.env) {
  const bundle = "com.ramimartinez.overtrained";
  const appId = Number(env.APPLE_STORE_APP_ID);
  const roots = (env.APPLE_STORE_ROOTS_BASE64 || "").split(",").filter(Boolean).map(root => Buffer.from(root.trim(), "base64"));
  if (!roots.length || !Number.isSafeInteger(appId) || appId < 1 || !env.APPLE_STORE_PRIVATE_KEY ||
      !env.APPLE_STORE_ISSUER_ID || !env.APPLE_STORE_KEY_ID) throw Error("Incomplete store configuration");
  // Apple’s client defers parsing the key until its first authenticated call.
  // Validate it even when this athlete has no previous transactions to look up.
  const pem = env.APPLE_STORE_PRIVATE_KEY.replace(/\\n/g, "\n");
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw Error("An ES256 App Store private key is required");
  }
  const verifier = new SignedDataVerifier(roots, true, environment, bundle, appId);
  const api = new AppStoreServerAPIClient(pem, env.APPLE_STORE_KEY_ID, env.APPLE_STORE_ISSUER_ID, bundle, environment);
  return { verifier, api, environment };
}

export function belongsTo(tx, owner, environment) {
  return Boolean(tx && tx.environment === environment && tx.bundleId === "com.ramimartinez.overtrained" &&
    typeof owner === "string" && uuid.test(owner) &&
    tx.appAccountToken?.toLowerCase() === owner.toLowerCase() && /^\d+$/.test(tx.originalTransactionId) &&
    tx.type === Type.AUTO_RENEWABLE_SUBSCRIPTION && PRO_PRODUCTS.includes(tx.productId));
}

// Apple's newest transaction in a purchase chain names a different athlete,
// for example after another 0vertrained account bought with the same Apple
// Account. `state` is that athlete's status to record, or null when the
// transaction names no athlete.
export class OwnedElsewhere extends Error {
  constructor(state) {
    super("Purchase belongs to another athlete");
    this.name = "OwnedElsewhere";
    this.state = state;
  }
}

// Resolve current state with Apple even when an old signed purchase is replayed.
// The original purchase alone cannot establish continued access after a refund.
export async function currentAppleStatus(store, owner, original) {
  const checkedAt = new Date().toISOString();
  const response = await store.api.getAllSubscriptionStatuses(original);
  const rows = (response.data || []).flatMap(group => group.lastTransactions || []);
  const item = rows.find(row => row.originalTransactionId === original);
  if (!item?.signedTransactionInfo) throw Error("Transaction not found in subscription group");
  const tx = await store.verifier.verifyAndDecodeTransaction(item.signedTransactionInfo);
  // Apart from the athlete, it must be this app's subscription and this chain.
  if (!belongsTo({ ...tx, appAccountToken: owner }, owner, store.environment) || tx.originalTransactionId !== original) {
    throw Error("Purchase ownership mismatch");
  }
  let until = null;
  if (!tx.revocationDate && !tx.isUpgraded) {
    if (item.status === Status.ACTIVE) until = tx.expiresDate;
    if (item.status === Status.BILLING_GRACE_PERIOD && item.signedRenewalInfo) {
      const renewal = await store.verifier.verifyAndDecodeRenewalInfo(item.signedRenewalInfo);
      if (renewal.originalTransactionId === original) until = renewal.gracePeriodExpiresDate;
    }
  }
  const state = { p_environment: store.environment, p_original: original, p_owner: owner,
    p_product: tx.productId, p_active_until: Number.isFinite(until) ? new Date(until).toISOString() : null, p_checked_at: checkedAt,
    p_purchased_at: Number.isFinite(tx.purchaseDate) ? new Date(tx.purchaseDate).toISOString() : null };
  const holder = typeof tx.appAccountToken === "string" ? tx.appAccountToken.toLowerCase() : null;
  if (holder !== owner.toLowerCase()) throw new OwnedElsewhere(belongsTo(tx, holder, store.environment) ? { ...state, p_owner: holder } : null);
  return state;
}

export function storeDatabase(mode, env = process.env) {
  const url = mode === "testflight" ? testflightDatabase : env.SUPABASE_URL;
  const key = mode === "testflight" ? env.TESTFLIGHT_SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw Error("Store database unavailable");
  const base = url.replace(/\/$/, "") + "/rest/v1/";
  const headers = { apikey: key, authorization: "Bearer " + key, "content-type": "application/json" };
  async function rows(filter) {
    const response = await fetch(base + "store_subscriptions?" + new URLSearchParams({
      select: "user_id,environment,original_transaction_id,product_id,active_until,checked_at", ...filter,
    }), { headers });
    if (!response.ok) throw Error("Could not read subscription");
    return response.json();
  }
  return { rows, admitted: owner => hasProfile(url, key, owner), async apply(state) {
    const response = await fetch(base + "rpc/apply_store_status", { method: "POST", headers, body: JSON.stringify(state) });
    if (!response.ok) throw Error("Could not store subscription");
  } };
}

export async function verifyAthlete(req, mode, env = process.env) {
  const authorization = req.headers.get("authorization") || "";
  if (!/^Bearer [^\s]+$/i.test(authorization)) return null;
  const url = mode === "testflight" ? testflightDatabase : env.SUPABASE_URL;
  const anon = mode === "testflight" ? env.TESTFLIGHT_SUPABASE_ANON_KEY : env.SUPABASE_ANON_KEY;
  if (!url || !anon) throw Error("Store authentication unavailable");
  const response = await fetch(url + "/auth/v1/user", {
    headers: { authorization, apikey: anon },
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw Error("Identity unavailable");
  return (await response.json()).id;
}

export function bestEntitlement(rows, date = Date.now()) {
  const current = rows.filter(row => Date.parse(row.active_until) > date && PRO_PRODUCTS.includes(row.product_id))
    .sort((a, b) => Date.parse(b.active_until) - Date.parse(a.active_until))[0];
  return { activeUntil: current?.active_until || null, productId: current?.product_id || null };
}
