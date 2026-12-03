import { appApiFetch } from "../appApi";
import { isDemoMode } from "../demoData";
import { nativePlugin } from "../native";
import { currentCloudSession } from "./cloudProvider";

// On the web a connection returns to the site, bound to the browser that
// started it. In the iPhone app (the public binary and the personal build)
// the provider's sign-in runs in a system authentication session that can't
// carry the athlete's session. So the app starts a native connection, and
// when the provider sends the athlete back it confirms the connection with
// the athlete's own session (netlify/functions/_native-oauth.js). Either way
// the result lands on Settings → Integrations (src/oauthReturn.js).
const ROUTES = {
  oura: { start: "/api/oura/auth", confirm: "/api/oura/confirm" },
  whoop: { start: "/api/whoop/auth", confirm: "/api/whoop/confirm" },
  strava: { start: "/api/strava/auth", confirm: "/api/strava/confirm" },
};
// The callbacks' own result codes; anything else reads as a connection that didn't finish.
const RESULT_CODE = /^[a-zA-Z0-9_]{1,48}$/;

const connected = provider => (provider === "oura" ? ["oura_connected", "true"] : [provider, "connected"]);

// openProvider rejects with this code when the connection never started (no
// session, or no authorize address from the server), so a caller can say so
// rather than that the sign-in was closed.
export const START_FAILED = "start_failed";
function startFailure(message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code: START_FAILED });
}

// OTDevice.authorizeProvider (ios/App/App/DevicePlugin.swift) rejects with
// these codes when the sign-in never opened: an address it won't open, one
// already open ("busy"), or a session iOS couldn't show. App builds from
// before the codes reject with only these messages. Anything else, such as
// the athlete closing the sign-in ("closed"), passes through unchanged.
const NATIVE_START_CODES = new Set([START_FAILED, "busy", "session_failed"]);
const NATIVE_START_MESSAGES = new Set([
  "The provider authorization address is invalid.",
  "Could not start authorization.",
  "Could not open the provider authorization session.",
  "Return to the app before starting another connection.",
]);
async function authorizeInApp(device, options) {
  try {
    return await device.authorizeProvider(options);
  } catch (error) {
    if (NATIVE_START_CODES.has(error?.code) || NATIVE_START_MESSAGES.has(error?.message)) {
      throw startFailure(error.message || "Could not start the connection.", error);
    }
    throw error;
  }
}

function appRequest(path, session, options = {}) {
  return appApiFetch(path, {
    ...options,
    headers: { accept: "application/json", authorization: `Bearer ${session.access_token}`, ...options.headers },
  });
}

// The authorize address of a connection the app will confirm. The address
// the caller passes comes from a web start, which only a browser can finish.
async function startNative(provider, session) {
  let response;
  try {
    response = await appRequest(ROUTES[provider].start + "?client=native", session);
  } catch (error) {
    throw startFailure("Could not start the connection.", error);
  }
  const body = response.ok ? await response.json().catch(() => null) : null;
  if (typeof body?.url !== "string") throw startFailure("Could not start the connection.");
  return body.url;
}

async function confirmNative(provider, returned) {
  const session = await currentCloudSession().catch(() => null);
  if (!session || returned.get("provider") !== provider) return { error: "connection_failed" };
  try {
    const response = await appRequest(ROUTES[provider].confirm, session, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: returned.get("state"), confirm: returned.get("confirm") }),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok && body?.connected === true) return { connected: true };
    return { error: RESULT_CODE.test(body?.error || "") ? body.error : "connection_failed" };
  } catch {
    return { error: "connection_failed" };
  }
}

// True when the app starts and confirms this provider's connection itself, so
// a caller needn't fetch a web authorize address first. Never in the demo,
// whose web start answers that nothing can connect.
export function connectsInApp(provider) {
  return !isDemoMode() && typeof nativePlugin("OTDevice")?.authorizeProvider === "function" && Object.hasOwn(ROUTES, provider);
}

export async function openProvider(url, provider) {
  const device = nativePlugin("OTDevice");
  if (typeof device?.authorizeProvider !== "function" || !Object.hasOwn(ROUTES, provider)) {
    window.location.href = url;
    return;
  }
  const session = await currentCloudSession().catch(error => { throw startFailure("Sign in to connect a provider.", error); });
  if (!session) throw startFailure("Sign in to connect a provider.");
  const { search } = await authorizeInApp(device, { url: await startNative(provider, session), provider });
  let params = new URLSearchParams(search);
  if (params.get("status") === "confirm") {
    const outcome = await confirmNative(provider, params);
    params = new URLSearchParams(outcome.connected ? [connected(provider)] : [[provider + "_error", outcome.error]]);
  }
  const [key, value] = connected(provider);
  if (params.get(key) !== value && !params.has(provider + "_error")) throw new Error("Could not confirm the connection.");
  window.location.assign("/?" + params.toString() + "#/settings");
}
