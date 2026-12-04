// A provider callback links an account only in the browser that started the
// connection: the start leaves a __Host- cookie (Path=/) with a hash of the
// state, and the callback refuses a state without its cookie.
// Connections the iPhone app starts work differently (native-oauth.test.js).
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import whoop from "../functions/whoop-auth.js";
import oura from "../functions/oura-auth.js";
import strava from "../functions/strava-auth.js";
import { oauthBackend } from "./oauth-backend.js";

const origin = "https://0vertrained.netlify.app";
const hash = state => createHash("sha256").update(state).digest("hex");
const handlers = { whoop, oura, strava };

let backend;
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
  backend = oauthBackend({ sessions: { session: "athlete-1" } });
  vi.stubGlobal("fetch", backend.fetch);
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
  it("starts with an HttpOnly __Host- cookie that binds the state to this browser", async () => {
    const { state, cookie } = await start(provider);
    expect(backend.row(state)).toMatchObject({ user_id: "athlete-1", client: "web" });
    expect(cookie).toBe(`__Host-ot_oauth_${provider}=${hash(state)}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
  });

  it("links in the browser that started the connection and clears the cookie", async () => {
    const { state } = await start(provider);
    const response = await callback(provider, state, `other=1; __Host-ot_oauth_${provider}=${hash(state)}`);
    expect(backend.exchanges).toEqual([expect.objectContaining({ provider, code: "provider-code" })]);
    expect(backend.linked).toEqual([expect.objectContaining({ user_id: "athlete-1", provider })]);
    expect(backend.row(state)).toBeNull();
    expect(response.headers.get("location")).not.toMatch(/_error=/);
    expect(response.headers.get("set-cookie")).toContain(`__Host-ot_oauth_${provider}=; Path=/; Max-Age=0`);
  });

  it.each([
    ["missing", () => ""],
    ["for another state", () => `__Host-ot_oauth_${provider}=${hash("someone-elses-state")}`],
    ["malformed", state => `__Host-ot_oauth_${provider}=${state}`],
    // Another host can plant a cookie whose name only looks like it, so those bind nothing.
    ["named without the __Host- prefix", state => `ot_oauth_${provider}=${hash(state)}`],
    ["named after a no-break space", state => `\u00a0__Host-ot_oauth_${provider}=${hash(state)}`],
    ["named in another case", state => `__HOST-ot_oauth_${provider}=${hash(state)}`],
  ])("refuses to link when the cookie is %s", async (_case, cookieFor) => {
    const { state } = await start(provider);
    const response = await callback(provider, state, cookieFor(state));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(`${provider}_error=state_token_mismatch`);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    // The state is left alone, holds no code, and no provider code is exchanged.
    expect(backend.row(state)).toMatchObject({ client: "web", code_ciphertext: null, confirm_hash: null });
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
  });
});

it("asks Strava for consent every time", async () => {
  const { url } = await start("strava");
  expect(url.searchParams.get("approval_prompt")).toBe("force");
});
