import { APP_RETURN, isOpenNativeState } from "./_native-oauth.js";
import { clearOAuthBindingCookie } from "./_oauth-binding.js";

// The iPhone app opens a provider's sign-in inside a system authentication
// session that carries neither the app's cookies nor its session, so this
// redirect is the session's first request. It is unauthenticated, so it opens
// only the authorize address of an open native state (_native-oauth.js): a
// connection the app started, which links only when the app confirms it with
// the athlete's own session. It never sets the web binding cookie
// (_oauth-binding.js); doing so would let anyone send an athlete a link that
// connects the athlete's provider account to theirs.
//
// The short-lived ot_auth_ cookie it sets only chooses where the session ends:
// back in the app (finishNativeProvider) rather than on the website.
const providers = {
  oura: "https://cloud.ouraring.com/oauth/authorize",
  strava: "https://www.strava.com/oauth/authorize",
  whoop: "https://api.prod.whoop.com/oauth/oauth2/auth",
};
const STATE = /^[a-zA-Z0-9_-]{8,128}$/;

export async function startNativeProvider(req) {
  const input = new URL(req.url);
  const provider = input.searchParams.get("provider");
  if (req.method !== "GET" || !Object.hasOwn(providers, provider)) return new Response(null, { status: 400 });
  let target, callback;
  try {
    target = new URL(input.searchParams.get("authorize"));
    callback = new URL(target.searchParams.get("redirect_uri"));
  } catch { return new Response(null, { status: 400 }); }
  const state = target.searchParams.get("state") || "";
  if (target.username || target.password || target.origin + target.pathname !== providers[provider] ||
      callback.origin !== input.origin || callback.pathname !== "/api/" + provider + "/callback" ||
      !STATE.test(state)) return new Response(null, { status: 400 });
  if (!(await isOpenNativeState(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { provider, state }))) {
    return new Response(null, { status: 400 });
  }
  const headers = new Headers({ location: target.href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  headers.append("set-cookie", `ot_auth_${provider}=${state}; Path=${callback.pathname}; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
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
