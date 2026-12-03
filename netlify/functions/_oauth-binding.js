// netlify/functions/_oauth-binding.js
// Ties a provider callback to the browser that started the connection.
//
// The server-side state row says which athlete started a connection, but not
// which browser. Without this, anyone could send an athlete the authorize link
// for a state they minted themselves, and the athlete's approval would connect
// the athlete's provider account to theirs. Starting a connection now also
// leaves a short-lived cookie holding a hash of the state, scoped to the
// callback path, and the callback refuses to link without a matching one.
//
// The cookie must be set in the same cookie jar that later reaches the
// callback, so only the authenticated web start response sets it (a
// same-origin fetch, then a navigation). The iPhone app's system
// authentication session can't be authenticated: connections it starts are
// confirmed by the app with the athlete's session instead (_native-oauth.js),
// which is weaker against a malicious app on the same iPhone; that file says
// how. Either way, a provider account links to only one 0VERTRAINED account
// (refuseProviderAccountLink in _provider-standard.js).
import crypto from "node:crypto";

const MAX_AGE_SECONDS = 600; // the state rows' 10-minute lifetime
const cookieName = provider => "ot_oauth_" + provider;
const callbackPath = provider => "/api/" + provider + "/callback";
const digest = state => crypto.createHash("sha256").update(String(state)).digest("hex");

export function oauthBindingCookie(provider, state) {
  return `${cookieName(provider)}=${digest(state)}; Path=${callbackPath(provider)}; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearOAuthBindingCookie(provider) {
  return `${cookieName(provider)}=; Path=${callbackPath(provider)}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

/** True only when the request carries the cookie set for exactly this state. */
export function oauthBindingMatches(req, provider, state) {
  if (typeof state !== "string" || !state) return false;
  const prefix = cookieName(provider) + "=";
  const expected = Buffer.from(digest(state));
  return (req.headers.get("cookie") || "").split(";")
    .map(part => part.trim())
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
