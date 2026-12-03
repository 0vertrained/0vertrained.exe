// The production site answers on 0vertrained.com and 0vertrained.netlify.app,
// and the binding cookie is host-only. Strava and WHOOP call back only to the
// redirect URI registered with them, on 0vertrained.netlify.app, so a
// connection started on 0vertrained.com comes back without its cookie. Its
// state names the origin it started on, and the callback sends it there once,
// where every check runs again (oauth-binding.test.js covers those checks).
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import whoop from "../functions/whoop-auth.js";
import oura from "../functions/oura-auth.js";
import strava from "../functions/strava-auth.js";
import { callbackRelayTarget, markStartingOrigin, startingOrigin } from "../functions/_oauth-binding.js";
import { oauthBackend } from "./oauth-backend.js";

const app = "https://0vertrained.netlify.app";
const site = "https://0vertrained.com";
const preview = "https://deploy-preview-24--0vertrained.netlify.app";
const APP_RETURN = "ovt-provider://completed?";
const hash = state => createHash("sha256").update(state).digest("hex");
const handlers = { whoop, oura, strava };
const stateLength = { whoop: 8, strava: 32 };

let backend;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://db.example.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "relay-test-encryption-key");
  for (const [name, value] of Object.entries({
    WHOOP_CLIENT_ID: "w", WHOOP_CLIENT_SECRET: "ws", WHOOP_REDIRECT_URI: app + "/api/whoop/callback",
    OURA_CLIENT_ID: "o", OURA_CLIENT_SECRET: "os", OURA_REDIRECT_URI: app + "/api/oura/callback",
    STRAVA_CLIENT_ID: "s", STRAVA_CLIENT_SECRET: "ss", STRAVA_REDIRECT_URI: app + "/api/strava/callback",
  })) vi.stubEnv(name, value);
  backend = oauthBackend({ sessions: { session: "athlete-1" } });
  vi.stubGlobal("fetch", backend.fetch);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function start(provider, origin, { native = false } = {}) {
  const response = await handlers[provider](new Request(`${origin}/api/${provider}/auth${native ? "?client=native" : ""}`, {
    headers: { authorization: "Bearer session", accept: "application/json" },
  }));
  const { url } = await response.json();
  const authorize = new URL(url);
  const state = authorize.searchParams.get("state");
  return { authorize, state, cookie: `ot_oauth_${provider}=${hash(state)}` };
}

const callback = (origin, provider, query, cookie) => handlers[provider](new Request(
  `${origin}/api/${provider}/callback?${query}`,
  cookie ? { headers: { cookie } } : {},
));
const codeFor = (state, extra = "") => `code=provider-code&state=${encodeURIComponent(state)}${extra}`;
const location = response => response.headers.get("location") || "";

describe.each(["whoop", "strava"])("%s callback relay", provider => {
  it("marks the production origin a web connection started on, keeping the state's shape", async () => {
    for (const origin of [app, site]) {
      const { authorize, state } = await start(provider, origin);
      expect(startingOrigin(state)).toBe(origin);
      expect(state).toMatch(new RegExp(`^[A-Za-z0-9_-]{${stateLength[provider]}}$`));
      // The provider still calls back to the one registered redirect URI.
      expect(authorize.searchParams.get("redirect_uri")).toBe(`${app}/api/${provider}/callback`);
    }
    expect((await start(provider, preview)).state).toMatch(new RegExp(`^[A-Za-z0-9_-]{${stateLength[provider]}}$`));
  });

  it("sends a callback for a connection started on 0vertrained.com back there, query unchanged", async () => {
    const { state } = await start(provider, site);
    const response = await callback(app, provider, codeFor(state, "&scope=read"));
    expect(response.status).toBe(302);
    const target = new URL(location(response));
    expect(target.origin + target.pathname).toBe(`${site}/api/${provider}/callback`);
    expect([...target.searchParams]).toEqual([["code", "provider-code"], ["state", state], ["scope", "read"], ["relayed", "1"]]);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    // Nothing is exchanged or claimed on the way through.
    expect(backend.exchanges).toEqual([]);
    expect(backend.row(state)).toMatchObject({ user_id: "athlete-1", client: "web", code_ciphertext: null });
  });

  it("links on 0vertrained.com when the relayed callback brings the cookie", async () => {
    const { state, cookie } = await start(provider, site);
    const relayed = location(await callback(app, provider, codeFor(state)));
    const response = await handlers[provider](new Request(relayed, { headers: { cookie } }));
    expect(backend.exchanges).toEqual([expect.objectContaining({ provider, code: "provider-code" })]);
    expect(backend.linked).toEqual([expect.objectContaining({ user_id: "athlete-1", provider })]);
    expect(backend.row(state)).toBeNull();
    expect(location(response)).toBe(`/?${provider}=connected#/settings`);
  });

  it("refuses on 0vertrained.com without the cookie, and never relays twice", async () => {
    const { state } = await start(provider, site);
    const relayed = location(await callback(app, provider, codeFor(state)));
    const response = await handlers[provider](new Request(relayed));
    expect(location(response)).toBe(`/?${provider}_error=state_token_mismatch#/settings`);
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
  });

  it("keeps a connection started on 0vertrained.netlify.app where it started", async () => {
    const { state } = await start(provider, app);
    const response = await callback(app, provider, codeFor(state));
    expect(location(response)).toBe(`/?${provider}_error=state_token_mismatch#/settings`);
    expect(backend.row(state)).toMatchObject({ client: "web" });
  });

  it("refuses, without relaying, a callback already marked relayed", async () => {
    const { state } = await start(provider, site);
    const response = await callback(app, provider, codeFor(state, "&relayed=1"));
    expect(location(response)).toBe(`/?${provider}_error=state_token_mismatch#/settings`);
  });

  it("refuses, without relaying, a state that was never stored", async () => {
    const unknown = markStartingOrigin("A".repeat(stateLength[provider]), new Request(site + "/"));
    expect(startingOrigin(unknown)).toBe(site);
    const response = await callback(app, provider, codeFor(unknown));
    expect(location(response)).toBe(`/?${provider}_error=state_token_mismatch#/settings`);
  });

  it("refuses, without relaying, a state that has expired", async () => {
    const { state } = await start(provider, site);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const response = await callback(app, provider, codeFor(state));
    expect(location(response)).toBe(`/?${provider}_error=state_token_mismatch#/settings`);
  });

  it("leaves a connection the iPhone app started to the app, wherever it started", async () => {
    const { state } = await start(provider, site, { native: true });
    const response = await callback(app, provider, codeFor(state));
    expect(location(response).startsWith(APP_RETURN)).toBe(true);
    expect(backend.row(state)).toMatchObject({ client: "native" });
  });

  it("shows a refusal on the origin that started the connection", async () => {
    const { state, cookie } = await start(provider, site);
    const relayed = await callback(app, provider, `error=access_denied&state=${encodeURIComponent(state)}`);
    expect(new URL(location(relayed)).origin).toBe(site);
    const response = await handlers[provider](new Request(location(relayed), { headers: { cookie } }));
    expect(location(response)).toBe(`/?${provider}_error=access_denied#/settings`);
    expect(backend.exchanges).toEqual([]);
    // A refusal for a connection started here stays here.
    const own = await start(provider, app);
    expect(location(await callback(app, provider, `error=access_denied&state=${encodeURIComponent(own.state)}`, own.cookie)))
      .toBe(`/?${provider}_error=access_denied#/settings`);
  });

  it("never relays from an origin the provider doesn't call back to", async () => {
    const { state } = await start(provider, site);
    for (const origin of [site, preview]) {
      expect(location(await callback(origin, provider, codeFor(state)))).toBe(`/?${provider}_error=state_token_mismatch#/settings`);
    }
    expect(backend.row(state)).toMatchObject({ client: "web" });
  });

  it("relays the other way when the registered redirect URI is on 0vertrained.com", async () => {
    vi.stubEnv(provider === "whoop" ? "WHOOP_REDIRECT_URI" : "STRAVA_REDIRECT_URI", `${site}/api/${provider}/callback`);
    const { state, cookie } = await start(provider, app);
    const relayed = location(await callback(site, provider, codeFor(state)));
    expect(new URL(relayed).origin).toBe(app);
    await handlers[provider](new Request(relayed, { headers: { cookie } }));
    expect(backend.linked).toEqual([expect.objectContaining({ user_id: "athlete-1", provider })]);
  });
});

describe("callbackRelayTarget", () => {
  const at = (origin, query = "code=c&state=" + markStartingOrigin("x".repeat(32), new Request(site + "/"))) =>
    new Request(`${origin}/api/strava/callback?${query}`);
  const state = req => new URL(req.url).searchParams.get("state");

  it("targets only the other production origin, from the registered callback origin", () => {
    const req = at(app);
    const target = callbackRelayTarget(req, "strava", state(req), `${app}/api/strava/callback`);
    expect(target.origin + target.pathname).toBe(`${site}/api/strava/callback`);
    expect(target.searchParams.get("relayed")).toBe("1");
    for (const origin of [site, preview, "https://evil.example"]) {
      const other = at(origin);
      expect(callbackRelayTarget(other, "strava", state(other), `${origin}/api/strava/callback`)).toBeNull();
    }
  });

  it("refuses an unparseable or missing redirect URI, and a state that names no production origin", () => {
    const req = at(app);
    expect(callbackRelayTarget(req, "strava", state(req), "not a url")).toBeNull();
    expect(callbackRelayTarget(req, "strava", state(req), undefined)).toBeNull();
    for (const missing of ["", null, "~" + "x".repeat(31), ".x"]) {
      expect(callbackRelayTarget(req, "strava", missing, `${app}/api/strava/callback`)).toBeNull();
    }
  });
});

describe("markStartingOrigin", () => {
  it("marks only production origins, in the base64url alphabet, without changing length", () => {
    for (let i = 0; i < 200; i++) {
      const state = "abcdefgh";
      for (const origin of [app, site]) {
        const marked = markStartingOrigin(state, new Request(origin + "/api/strava/auth"));
        expect(marked).toMatch(/^[A-Za-z0-9_-]{8}$/);
        expect(marked.slice(1)).toBe("bcdefgh");
        expect(startingOrigin(marked)).toBe(origin);
      }
      expect(markStartingOrigin(state, new Request(preview + "/api/strava/auth"))).toBe(state);
    }
  });
});

it("leaves Oura alone: its redirect follows the origin that started the connection", async () => {
  const { authorize, state } = await start("oura", site);
  expect(authorize.searchParams.get("redirect_uri")).toBe(`${site}/api/oura/callback`);
  const response = await callback(app, "oura", codeFor(state));
  expect(location(response)).toBe("/settings?oura_error=state_token_mismatch");
  expect(backend.exchanges).toEqual([]);
});
