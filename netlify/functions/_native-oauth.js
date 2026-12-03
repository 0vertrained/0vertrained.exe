// netlify/functions/_native-oauth.js
// Connections started in the iPhone app finish with the athlete's own session.
//
// A web connection links only in the browser that started it
// (_oauth-binding.js). The iPhone app signs in to a provider inside a system
// authentication session (ios/App/App/DevicePlugin.swift) that carries neither
// the athlete's session nor that cookie. So the app marks its start as native
// (client=native on /api/<provider>/auth), and a native connection finishes in
// three steps:
// 1. /api/ios-provider (_ios-provider.js) opens the provider's sign-in only
//    for an unexpired native state that hasn't reached its callback yet, at an
//    authorize address the server builds again (_provider-authorize.js).
// 2. The callback doesn't link. It keeps the provider's code on the state row,
//    encrypted like the stored tokens, for ten minutes, and returns to the app
//    with the state and a one-time confirmation token:
//    ovt-provider://completed?status=confirm&provider=…&state=…&confirm=…
// 3. The app posts the state and the token to /api/<provider>/confirm with its
//    session. The row is claimed once, and the connection links only when that
//    session belongs to the athlete who started it.
//
// What this does and doesn't defend against. The token travels back over the
// ovt-provider custom URL scheme, and any other app on the same iPhone can
// register that scheme too; iOS doesn't tie a custom-scheme callback to the
// app that started the sign-in. So:
// • A link alone fails. Someone who starts a connection and sends its link to
//   another athlete, with nothing installed on that athlete's phone, never
//   gets the token, and the session check refuses the athlete who finished it.
// • A malicious app on the athlete's own iPhone can receive the state and the
//   token and pass them to whoever started the connection, whose session the
//   confirm then accepts. The remaining defence is that a provider account
//   links to one 0VERTRAINED account (refuseProviderAccountLink in
//   _provider-standard.js): an athlete who already connected that provider
//   account keeps it, and the confirm is refused. A provider account not yet
//   linked anywhere still links to whoever started the connection.
// The complete fix, and the recommended next step, is a callback on an https
// Associated Domain (ASWebAuthenticationSession.Callback.https, iOS 17.4+),
// which only this app can receive. It needs the domain set up for the app in
// the Apple Developer portal and testing on a device.
import crypto from "node:crypto";
import {
  PROVIDERS,
  decryptSecret,
  encryptSecret,
  json,
  purgeExpiredOAuthStates,
  resolveUserIdFromBearer,
  serviceHeaders,
  tokenEncryptionConfigured,
} from "./_provider-standard.js";

export const NATIVE_CLIENT = "native";
// Where the app's authentication session ends (DevicePlugin.swift listens for it).
export const APP_RETURN = "ovt-provider://completed?";
const HOLD_MS = 10 * 60 * 1000;
const STATE = /^[A-Za-z0-9_-]{8,128}$/;
const CONFIRM_TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

const digest = value => crypto.createHash("sha256").update(String(value)).digest("hex");

/** True when the start request asks for a connection the iPhone app will confirm. */
export function wantsNativeClient(req) {
  return new URL(req.url).searchParams.get("client") === NATIVE_CLIENT;
}

// WHOOP keeps its own state table. Oura and Strava share one, keyed by provider.
function nativeStateQuery(provider, state, filters) {
  const whoop = provider === PROVIDERS.WHOOP;
  const query = new URLSearchParams({ state: "eq." + state });
  if (!whoop) query.set("provider", "eq." + provider);
  query.set("client", "eq." + NATIVE_CLIENT);
  for (const [key, value] of Object.entries(filters)) query.set(key, value);
  return { table: whoop ? "whoop_oauth_state" : "provider_oauth_state", query };
}

async function stateRows(response, state) {
  if (!response.ok) return null;
  const rows = await response.json();
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.state === state ? rows[0] : null;
}

/** A redirect that ends the app's authentication session with these results. */
export function appReturn(params, extraCookies = []) {
  const headers = new Headers({ location: APP_RETURN + params, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  for (const cookie of extraCookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/** True for this provider's unexpired native state that hasn't reached its callback. */
export async function isOpenNativeState(supabaseUrl, serviceKey, { provider, state }) {
  if (!supabaseUrl || !serviceKey || !STATE.test(state || "")) return false;
  const { table, query } = nativeStateQuery(provider, state, {
    code_ciphertext: "is.null",
    expires_at: "gt." + new Date().toISOString(),
    select: "state",
  });
  try {
    return Boolean(await stateRows(await fetch(`${supabaseUrl}/rest/v1/${table}?${query}`, { headers: serviceHeaders(serviceKey) }), state));
  } catch {
    return false;
  }
}

/**
 * For a callback without the web binding cookie. When the state is an open
 * native one, keeps the code for the app to confirm and resolves the redirect
 * back to the app. Resolves null for any other state, which the caller refuses.
 */
export async function holdNativeGrant(supabaseUrl, serviceKey, { provider, state, code, scope = null, env = process.env }) {
  if (!supabaseUrl || !serviceKey || !STATE.test(state || "") || !code) return null;
  const now = Date.now();
  const { table, query } = nativeStateQuery(provider, state, {
    code_ciphertext: "is.null",
    expires_at: "gt." + new Date(now).toISOString(),
    select: "state",
  });
  const codeCiphertext = encryptSecret(code, env);
  const token = crypto.randomBytes(32).toString("base64url");
  const request = codeCiphertext
    ? {
        method: "PATCH",
        headers: serviceHeaders(serviceKey, { "content-type": "application/json", Prefer: "return=representation" }),
        body: JSON.stringify({
          code_ciphertext: codeCiphertext,
          granted_scope: scope || null,
          confirm_hash: digest(token),
          expires_at: new Date(now + HOLD_MS).toISOString(),
        }),
      }
    // Without the encryption key the code can't be kept, so the attempt ends here.
    : { method: "DELETE", headers: serviceHeaders(serviceKey, { Prefer: "return=representation" }) };
  try {
    // The update only matches a state that hasn't held a code: a callback
    // replayed with the same state finds nothing.
    if (!(await stateRows(await fetch(`${supabaseUrl}/rest/v1/${table}?${query}`, request), state))) return null;
  } catch {
    return null;
  }
  return appReturn(codeCiphertext
    ? new URLSearchParams({ status: "confirm", provider, state, confirm: token })
    : new URLSearchParams({ [provider + "_error"]: "token_storage_unconfigured" }));
}

/**
 * POST /api/<provider>/confirm { state, confirm } with the athlete's session.
 * Claims the held code at most once. Resolves { userId, code, scope } for the
 * athlete who started the connection, or { response } to send as it is.
 */
export async function claimNativeGrant(req, provider, env = process.env) {
  if (req.method !== "POST") return { response: json({ error: "Method not allowed" }, 405) };
  const supabaseUrl = env.SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const userId = await resolveUserIdFromBearer(req, env).catch(() => null);
  if (!userId) return { response: json({ error: "not_authenticated" }, 401) };

  const body = await req.json().catch(() => null);
  const state = typeof body?.state === "string" ? body.state : "";
  const token = typeof body?.confirm === "string" ? body.confirm : "";
  if (!STATE.test(state) || !CONFIRM_TOKEN.test(token)) return { response: json({ error: "state_expired" }, 400) };

  const { table, query } = nativeStateQuery(provider, state, {
    confirm_hash: "eq." + digest(token),
    code_ciphertext: "not.is.null",
    expires_at: "gt." + new Date().toISOString(),
    select: "state,user_id,code_ciphertext,granted_scope",
  });
  // DELETE … RETURNING is the claim, so a code is confirmed at most once,
  // whoever asks.
  const row = await fetch(`${supabaseUrl}/rest/v1/${table}?${query}`, {
    method: "DELETE",
    headers: serviceHeaders(serviceKey, { Prefer: "return=representation" }),
  }).then(response => stateRows(response, state)).catch(() => null);
  await purgeExpiredOAuthStates(supabaseUrl, serviceKey, provider);
  if (!row) return { response: json({ error: "state_expired" }, 400) };
  // Another athlete's connection. Its code is gone now and nothing links.
  if (row.user_id !== userId) return { response: json({ error: "state_token_mismatch" }, 403) };

  let code;
  try { code = decryptSecret(row.code_ciphertext, env); } catch { /* a key changed since the callback */ }
  if (!code) return { response: json({ error: tokenEncryptionConfigured(env) ? "connection_failed" : "token_storage_unconfigured" }, 500) };
  return { userId, code, scope: row.granted_scope || null };
}

/** The confirm answer, in the callbacks' result codes (src/oauthReturn.js). */
export function confirmResponse(result) {
  if (result?.ok) return json({ connected: true });
  // A provider account linked to another athlete is refused like another athlete's state.
  const error = result?.error || "connection_failed";
  return json({ error }, error === "state_token_mismatch" ? 403 : 502);
}
