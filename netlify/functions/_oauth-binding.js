// netlify/functions/_oauth-binding.js
// Ties a provider callback to the browser that started the connection.
//
// The server-side state row says which athlete started a connection, but not
// which browser. Without this, anyone could send an athlete the authorize link
// for a state they minted themselves, and the athlete's approval would connect
// the athlete's provider account to theirs. Starting a connection now also
// leaves a short-lived cookie holding a hash of the state, and the callback
// refuses to link without a matching one.
//
// The cookie's name starts with __Host-, so a browser keeps it only when this
// origin sets it over HTTPS, with Path=/ and no Domain. No other host can plant
// one with the hash of its own state: not a subdomain of 0vertrained.com
// setting Domain=0vertrained.com, and not a forged plain-HTTP answer for
// 0vertrained.com. 0vertrained.netlify.app is out of their reach anyway
// (netlify.app is a public suffix and .app is HSTS-preloaded), but
// 0vertrained.com isn't, and its cookie jar decides Oura connections started
// there and relayed Strava and WHOOP callbacks (below). The prefix requires
// Path=/, so the cookie goes with every request to its origin for its ten
// minutes; only the callbacks read it.
//
// The cookie must be set in the same cookie jar that later reaches the
// callback, so only the authenticated web start response sets it (a
// same-origin fetch, then a navigation). The iPhone app's system
// authentication session can't be authenticated: connections it starts are
// confirmed by the app with the athlete's session instead (_native-oauth.js),
// which is weaker against a malicious app on the same iPhone; that file says
// how. Either way, a provider account links to only one 0VERTRAINED account
// (refuseProviderAccountLink in _provider-standard.js).
//
// The production site answers on two origins, and the cookie is host-only.
// Strava and WHOOP send every callback to the one redirect URI registered with
// them, on 0vertrained.netlify.app, so a connection started on
// 0vertrained.com comes back without its cookie. A web start on either origin
// marks the origin in its state (markStartingOrigin), and
// relayToStartingOrigin sends such a callback on once, query unchanged, to
// the origin the state names, where the browser that started the connection
// holds the cookie. The callback there makes every check again, so nothing
// links that wouldn't have linked had the provider called that origin
// directly.
import crypto from "node:crypto";
import { PROVIDERS, serviceHeaders } from "./_provider-standard.js";

const MAX_AGE_SECONDS = 600; // the state rows' 10-minute lifetime
const cookieName = provider => "__Host-ot_oauth_" + provider;
const callbackPath = provider => "/api/" + provider + "/callback";
const digest = state => crypto.createHash("sha256").update(String(state)).digest("hex");

export function oauthBindingCookie(provider, state) {
  return `${cookieName(provider)}=${digest(state)}; Path=/; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearOAuthBindingCookie(provider) {
  return `${cookieName(provider)}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

/** True only when the request carries the cookie set for exactly this state. */
export function oauthBindingMatches(req, provider, state) {
  if (typeof state !== "string" || !state) return false;
  const prefix = cookieName(provider) + "=";
  const expected = Buffer.from(digest(state));
  // Names are read as browsers send them, with only spaces and tabs around
  // each pair. trim() would also strip a no-break space, so a cookie named
  // "\u00a0__Host-...", which browsers keep without the prefix's rules, would
  // pass for this one. (Browsers following RFC 6265bis also refuse a nameless
  // cookie whose value starts with __Host-, which would read the same here.)
  return (req.headers.get("cookie") || "").split(";")
    .map(part => part.replace(/^[ \t]+|[ \t]+$/g, ""))
    .filter(part => part.startsWith(prefix))
    .map(part => part.slice(prefix.length))
    .some(value => /^[0-9a-f]{64}$/.test(value) && crypto.timingSafeEqual(Buffer.from(value), expected));
}

/** The same response with one more Set-Cookie header. */
export function withCookie(response, cookie) {
  const headers = new Headers(response.headers);
  headers.append("set-cookie", cookie);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// The production origins. A web state started on one of them takes its first
// character from that origin's half of the base64url alphabet, which both
// states' generators use: Strava's 32 characters and WHOOP's 8 (WHOOP takes
// nothing longer, so nothing can be added). The mark costs one of the state's
// random bits, and it is no secret: it only says where to send a callback,
// and a state edited to point elsewhere matches no stored state.
const STATE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const ORIGIN_HALVES = new Map([
  ["https://0vertrained.netlify.app", STATE_ALPHABET.slice(0, 32)],
  ["https://0vertrained.com", STATE_ALPHABET.slice(32)],
]);
// Marks a relayed callback, so it is never relayed again.
const RELAYED = "relayed";

/** state with its first character marking req's origin, when that is a production origin. */
export function markStartingOrigin(state, req) {
  const half = ORIGIN_HALVES.get(new URL(req.url).origin);
  if (!half || typeof state !== "string" || !state) return state;
  return half[crypto.randomInt(half.length)] + state.slice(1);
}

/** The production origin a state's first character names, or null. */
export function startingOrigin(state) {
  if (typeof state !== "string" || !state) return null;
  for (const [origin, half] of ORIGIN_HALVES) if (half.includes(state[0])) return origin;
  return null;
}

/**
 * The same callback on the production origin the state was started on, query
 * unchanged and marked relayed, or null. Only a callback on the origin of the
 * provider's registered redirect URI relays, only to the other production
 * origin, and never one already relayed.
 */
export function callbackRelayTarget(req, provider, state, redirectUri) {
  const url = new URL(req.url);
  if (!ORIGIN_HALVES.has(url.origin) || url.searchParams.has(RELAYED)) return null;
  let registered;
  try {
    registered = new URL(String(redirectUri || "").trim()).origin;
  } catch {
    return null;
  }
  const started = startingOrigin(state);
  if (registered !== url.origin || !started || started === url.origin) return null;
  const target = new URL(callbackPath(provider), started);
  target.search = url.search;
  target.searchParams.set(RELAYED, "1");
  return target;
}

/** True for this provider's unexpired state that a web browser started. Never throws. */
export async function isOpenWebState(supabaseUrl, serviceKey, { provider, state }) {
  if (!supabaseUrl || !serviceKey || !provider || typeof state !== "string" || !state) return false;
  const whoop = provider === PROVIDERS.WHOOP;
  const query = new URLSearchParams({ state: "eq." + state });
  if (!whoop) query.set("provider", "eq." + provider);
  query.set("client", "eq.web");
  query.set("expires_at", "gt." + new Date().toISOString());
  query.set("select", "state");
  try {
    const r = await fetch(`${supabaseUrl}/rest/v1/${whoop ? "whoop_oauth_state" : "provider_oauth_state"}?${query}`, { headers: serviceHeaders(serviceKey) });
    if (!r.ok) return false;
    const rows = await r.json();
    return Array.isArray(rows) && rows.length === 1 && rows[0]?.state === state;
  } catch {
    return false;
  }
}

/**
 * For a Strava or WHOOP callback without this state's binding cookie: a
 * redirect that hands it, code and all, to the production origin the state
 * was started on when that is the other one and the state is an open web
 * connection, or null. Reads the state, never consumes it, so the callback on
 * that origin can still claim it.
 */
export async function relayToStartingOrigin(req, provider, state, redirectUri, env = process.env) {
  if (!state || oauthBindingMatches(req, provider, state)) return null;
  const target = callbackRelayTarget(req, provider, state, redirectUri);
  if (!target) return null;
  if (!(await isOpenWebState(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { provider, state }))) return null;
  return new Response(null, {
    status: 302,
    headers: {
      location: target.href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
