import { APP_RETURN, isOpenNativeState } from "./_native-oauth.js";
import { clearOAuthBindingCookie } from "./_oauth-binding.js";
import { AUTHORIZE_ENDPOINTS, providerAuthorizeUrl } from "./_provider-authorize.js";

// The iPhone app opens a provider's sign-in inside a system authentication
// session that carries neither the app's cookies nor its session, so this
// redirect is the session's first request. It is unauthenticated, so it opens
// the sign-in only for an open native state (_native-oauth.js): a connection
// the app started, which links only when the app confirms it with the
// athlete's own session. It never sets the web binding cookie
// (_oauth-binding.js); doing so would let anyone send an athlete a link that
// connects the athlete's provider account to theirs.
//
// The app passes the authorize address its start returned, and only that
// address's state is read. The redirect goes to the address the server builds
// for that state (_provider-authorize.js), so a changed client, callback,
// scope or consent setting (Strava's approval_prompt) never reaches the
// provider from here. Someone can still send an athlete straight to the
// provider with a state they started; the callback can't tell, which is why
// the confirm also checks the provider account (_native-oauth.js).
//
// The short-lived ot_auth_ cookie it sets only chooses where the session ends:
// back in the app (finishNativeProvider) rather than on the website.
const STATE = /^[a-zA-Z0-9_-]{8,128}$/;

export async function startNativeProvider(req) {
  const input = new URL(req.url);
  const provider = input.searchParams.get("provider");
  if (req.method !== "GET" || !Object.hasOwn(AUTHORIZE_ENDPOINTS, provider)) return new Response(null, { status: 400 });
  let passed;
  try { passed = new URL(input.searchParams.get("authorize")); } catch { return new Response(null, { status: 400 }); }
  const state = passed.searchParams.get("state") || "";
  if (passed.username || passed.password || passed.origin + passed.pathname !== AUTHORIZE_ENDPOINTS[provider] ||
      !STATE.test(state)) return new Response(null, { status: 400 });
  if (!(await isOpenNativeState(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { provider, state }))) {
    return new Response(null, { status: 400 });
  }
  const target = providerAuthorizeUrl(provider, state, req);
  if (!target) return new Response(null, { status: 400 });
  const headers = new Headers({ location: target.href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  headers.append("set-cookie", `ot_auth_${provider}=${state}; Path=/api/${provider}/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
  return new Response(null, { status: 302, headers });
}

// Sends the callback's result back to the app's authentication session. A
// held native code already returns there (status=confirm); any other result
// does when the session's ot_auth_ cookie matches the state.
export function finishNativeProvider(req, response, provider) {
  const location = response.headers.get("location") || "";
  const held = location.startsWith(APP_RETURN);
  const state = new URL(req.url).searchParams.get("state");
  const cookie = (req.headers.get("cookie") || "").split(";").map(item => item.trim());
  if (!held && (!state || !STATE.test(state) || !cookie.includes("ot_auth_" + provider + "=" + state))) return response;
  let target = location;
  if (!held) {
    const returned = location.startsWith("/") ? new URL(location, req.url).searchParams : new URLSearchParams();
    const successKey = provider === "oura" ? "oura_connected" : provider;
    const successValue = provider === "oura" ? "true" : "connected";
    const result = new URLSearchParams();
    if (returned.get(successKey) === successValue) result.set(successKey, successValue);
    else {
      const error = returned.get(provider + "_error");
      result.set(provider + "_error", /^[a-zA-Z0-9_]{1,48}$/.test(error || "") ? error : "connection_failed");
    }
    target = APP_RETURN + result;
  }
  const headers = new Headers({ location: target, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  headers.append("set-cookie", `ot_auth_${provider}=; Path=/api/${provider}/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  headers.append("set-cookie", clearOAuthBindingCookie(provider));
  return new Response(null, { status: 302, headers });
}
