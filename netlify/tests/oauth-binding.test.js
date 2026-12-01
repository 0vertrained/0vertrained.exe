// A provider callback links an account only in the browser that started the
// connection: the start leaves a cookie with a hash of the state, scoped to the
// callback path, and the callback refuses a state without its cookie.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import whoop from "../functions/whoop-auth.js";
import oura from "../functions/oura-auth.js";
import strava from "../functions/strava-auth.js";
import { finishNativeProvider, startNativeProvider } from "../functions/_ios-provider.js";
import { oauthBindingMatches } from "../functions/_oauth-binding.js";

const origin = "https://0vertrained.netlify.app";
const hash = state => createHash("sha256").update(state).digest("hex");
const tokenUrls = {
  whoop: "https://api.prod.whoop.com/oauth/oauth2/token",
  oura: "https://api.ouraring.com/oauth/token",
  strava: "https://www.strava.com/oauth/token",
};
const handlers = { whoop, oura, strava };

let states, tokenExchanges;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://db.example.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "binding-test-encryption-key");
  for (const [name, value] of Object.entries({
    WHOOP_CLIENT_ID: "w", WHOOP_CLIENT_SECRET: "ws", WHOOP_REDIRECT_URI: origin + "/api/whoop/callback",
    OURA_CLIENT_ID: "o", OURA_CLIENT_SECRET: "os", OURA_REDIRECT_URI: origin + "/api/oura/callback",
    STRAVA_CLIENT_ID: "s", STRAVA_CLIENT_SECRET: "ss", STRAVA_REDIRECT_URI: origin + "/api/strava/callback",
  })) vi.stubEnv(name, value);
  states = new Map();
  tokenExchanges = [];
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || "GET").toUpperCase();
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "athlete-1" });
    if (/\/rest\/v1\/(provider|whoop)_oauth_state$/.test(url.pathname)) {
      if (method === "POST") {
        const row = JSON.parse(init.body);
        states.set(row.state, row);
        return new Response(null, { status: 201 });
      }
      const state = url.searchParams.get("state")?.replace(/^eq\./, "");
      const row = state ? states.get(state) : null;
      if (state) states.delete(state);
      return Response.json(row ? [row] : []);
    }
    if (Object.values(tokenUrls).includes(url.origin + url.pathname)) {
      tokenExchanges.push(url.host);
      return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, athlete: { id: 7 } });
    }
    return Response.json([]);
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function start(provider) {
  const response = await handlers[provider](new Request(`${origin}/api/${provider}/auth`, {
    headers: { authorization: "Bearer session", accept: "application/json" },
  }));
  const { url } = await response.json();
  return { url: new URL(url), state: new URL(url).searchParams.get("state"), cookie: response.headers.get("set-cookie") };
}

const callback = (provider, state, cookie) => handlers[provider](new Request(
  `${origin}/api/${provider}/callback?code=provider-code&state=${encodeURIComponent(state)}`,
  cookie ? { headers: { cookie } } : {},
));

describe.each(["whoop", "oura", "strava"])("%s account linking", provider => {
  it("starts with an HttpOnly cookie that binds the state to this browser", async () => {
    const { state, cookie } = await start(provider);
    expect(states.has(state)).toBe(true);
    expect(cookie).toBe(`ot_oauth_${provider}=${hash(state)}; Path=/api/${provider}/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
  });

  it("links in the browser that started the connection and clears the cookie", async () => {
    const { state } = await start(provider);
    const response = await callback(provider, state, `other=1; ot_oauth_${provider}=${hash(state)}`);
    expect(tokenExchanges).toHaveLength(1);
    expect(states.has(state)).toBe(false);
    expect(response.headers.get("location")).not.toMatch(/_error=/);
    expect(response.headers.get("set-cookie")).toContain(`ot_oauth_${provider}=; Path=/api/${provider}/callback; Max-Age=0`);
  });

  it.each([
    ["missing", () => ""],
    ["for another state", () => `ot_oauth_${provider}=${hash("someone-elses-state")}`],
    ["malformed", state => `ot_oauth_${provider}=${state}`],
  ])("refuses to link when the cookie is %s", async (_case, cookieFor) => {
    const { state } = await start(provider);
    const response = await callback(provider, state, cookieFor(state));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(`${provider}_error=state_token_mismatch`);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    // The state is left alone and no provider code is exchanged.
    expect(states.has(state)).toBe(true);
    expect(tokenExchanges).toEqual([]);
  });
});

it("asks Strava for consent every time", async () => {
  const { url } = await start("strava");
  expect(url.searchParams.get("approval_prompt")).toBe("force");
});

describe("iPhone authentication session", () => {
  const state = "abcd1234efgh";
  const authorize = "https://api.prod.whoop.com/oauth/oauth2/auth?state=" + state +
    "&redirect_uri=" + encodeURIComponent(origin + "/api/whoop/callback");

  it("sets the binding cookie inside the session that will reach the callback", () => {
    const response = startNativeProvider(new Request(origin + "/api/ios-provider?provider=whoop&authorize=" + encodeURIComponent(authorize)));
    const cookies = response.headers.getSetCookie();
    expect(cookies).toContain(`ot_oauth_whoop=${hash(state)}; Path=/api/whoop/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
    expect(cookies.some(cookie => cookie.startsWith("ot_auth_whoop=" + state + ";"))).toBe(true);
    const request = new Request(origin + "/api/whoop/callback?state=" + state, { headers: { cookie: cookies.map(c => c.split(";")[0]).join("; ") } });
    expect(oauthBindingMatches(request, "whoop", state)).toBe(true);
    expect(oauthBindingMatches(request, "oura", state)).toBe(false);
  });

  it("clears both cookies when the result returns to the app", () => {
    const request = new Request(origin + "/api/whoop/callback?code=c&state=" + state, { headers: { cookie: "ot_auth_whoop=" + state } });
    const result = finishNativeProvider(request, new Response(null, { status: 302, headers: { location: "/?whoop=connected#/settings" } }), "whoop");
    expect(result.headers.get("location")).toBe("ovt-provider://completed?whoop=connected");
    const cookies = result.headers.getSetCookie();
    expect(cookies).toContain("ot_oauth_whoop=; Path=/api/whoop/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
    expect(cookies.some(cookie => cookie.startsWith("ot_auth_whoop=;"))).toBe(true);
  });
});
