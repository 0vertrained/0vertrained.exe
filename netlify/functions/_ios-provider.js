import { clearOAuthBindingCookie, oauthBindingCookie } from "./_oauth-binding.js";

// OAuth itself still runs through each provider's normal single-use state
// verification and token exchange. The short-lived ot_auth_ cookie selects the
// completion destination for an iPhone system web-authentication session. That
// session doesn't share the app's cookies, so this redirect, the first request
// inside it, also sets the cookie that binds the callback to it
// (see _oauth-binding.js).
const providers = {
  oura: "https://cloud.ouraring.com/oauth/authorize",
  strava: "https://www.strava.com/oauth/authorize",
  whoop: "https://api.prod.whoop.com/oauth/oauth2/auth",
};

export function startNativeProvider(req) {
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
      !/^[a-zA-Z0-9_-]{8,128}$/.test(state)) return new Response(null, { status: 400 });
  const headers = new Headers({ location: target.href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  headers.append("set-cookie", `ot_auth_${provider}=${state}; Path=${callback.pathname}; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
  headers.append("set-cookie", oauthBindingCookie(provider, state));
  return new Response(null, { status: 302, headers });
}

export function finishNativeProvider(req, response, provider) {
  const state = new URL(req.url).searchParams.get("state");
  const cookie = (req.headers.get("cookie") || "").split(";").map(item => item.trim());
  if (!state || !/^[a-zA-Z0-9_-]{8,128}$/.test(state) || !cookie.includes("ot_auth_" + provider + "=" + state)) return response;
  const location = response.headers.get("location");
  const returned = location?.startsWith("/") ? new URL(location, req.url).searchParams : new URLSearchParams();
  const successKey = provider === "oura" ? "oura_connected" : provider;
  const successValue = provider === "oura" ? "true" : "connected";
  const result = new URLSearchParams();
  if (returned.get(successKey) === successValue) result.set(successKey, successValue);
  else {
    const error = returned.get(provider + "_error");
    result.set(provider + "_error", /^[a-zA-Z0-9_]{1,48}$/.test(error || "") ? error : "connection_failed");
  }
  const headers = new Headers({ location: "ovt-provider://completed?" + result, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  headers.append("set-cookie", `ot_auth_${provider}=; Path=/api/${provider}/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  headers.append("set-cookie", clearOAuthBindingCookie(provider));
  return new Response(null, { status: 302, headers });
}
