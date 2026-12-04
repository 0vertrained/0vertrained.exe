// Connections started in the iPhone app finish with the athlete's own session
// (_native-oauth.js). /api/ios-provider opens only an open native state and
// sets no binding cookie, the callback keeps the code instead of linking, and
// the app confirms with its session and the one-time token the callback gave it.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import whoop from "../functions/whoop-auth.js";
import oura from "../functions/oura-auth.js";
import strava from "../functions/strava-auth.js";
import iosProvider from "../functions/ios-provider.js";
import prefetch from "../functions/wearable-prefetch.js";
import ouraSync from "../functions/oura-sync.js";
import { finishNativeProvider } from "../functions/_ios-provider.js";
import { REFRESH_LEASE_MS, decryptSecret, encryptSecret } from "../functions/_provider-standard.js";
import { WHOOP_NO_CYCLES, oauthBackend } from "./oauth-backend.js";

const origin = "https://0vertrained.netlify.app";
const APP_RETURN = "ovt-provider://completed?";
const handlers = { whoop, oura, strava };
const sha256 = value => createHash("sha256").update(value).digest("hex");

let backend;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://db.example.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "native-test-encryption-key");
  for (const [name, value] of Object.entries({
    WHOOP_CLIENT_ID: "w", WHOOP_CLIENT_SECRET: "ws", WHOOP_REDIRECT_URI: origin + "/api/whoop/callback",
    OURA_CLIENT_ID: "o", OURA_CLIENT_SECRET: "os", OURA_REDIRECT_URI: origin + "/api/oura/callback",
    STRAVA_CLIENT_ID: "s", STRAVA_CLIENT_SECRET: "ss", STRAVA_REDIRECT_URI: origin + "/api/strava/callback",
  })) vi.stubEnv(name, value);
  backend = oauthBackend({ sessions: { "athlete-token": "athlete-1", "attacker-token": "attacker-1", "victim-token": "victim-1" } });
  vi.stubGlobal("fetch", backend.fetch);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function start(provider, token = "athlete-token", { native = true } = {}) {
  const response = await handlers[provider](new Request(`${origin}/api/${provider}/auth${native ? "?client=native" : ""}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  }));
  const { url } = await response.json();
  return { authorize: url, state: new URL(url).searchParams.get("state"), cookies: response.headers.getSetCookie() };
}

const openSession = (provider, authorize) => iosProvider(new Request(
  `${origin}/api/ios-provider?provider=${provider}&authorize=${encodeURIComponent(authorize)}`,
));

// The cookies a response left, as the browser sends them back.
const jar = response => response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).filter(cookie => !cookie.endsWith("=")).join("; ");

const callback = (provider, state, { code = "provider-code", cookie = "", query = "" } = {}) => handlers[provider](new Request(
  `${origin}/api/${provider}/callback?code=${code}&state=${encodeURIComponent(state)}${query}`,
  { headers: { cookie } },
));

const confirm = (provider, token, body, method = "POST") => handlers[provider](new Request(`${origin}/api/${provider}/confirm`, {
  method,
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
  ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
}));

function appResult(response) {
  const location = response.headers.get("location") || "";
  expect(location.startsWith(APP_RETURN)).toBe(true);
  return new URLSearchParams(location.slice(APP_RETURN.length));
}

// Start in the app, open the session, sign in at the provider and come back.
async function signIn(provider, token = "athlete-token", { code = "provider-code" } = {}) {
  const { authorize, state } = await start(provider, token);
  const opened = await openSession(provider, authorize);
  const landing = await callback(provider, state, { code, cookie: jar(opened), query: provider === "strava" ? "&scope=read,activity:read_all" : "" });
  return { state, landing, returned: appResult(landing) };
}

// A connection finished in the app with this session.
async function connectInApp(provider, token, code) {
  const { state, returned } = await signIn(provider, token, { code });
  return confirm(provider, token, { state, confirm: returned.get("confirm") });
}

describe.each(["whoop", "oura", "strava"])("%s connection started in the iPhone app", provider => {
  it("marks the state native and leaves no binding cookie", async () => {
    const native = await start(provider);
    expect(backend.row(native.state)).toMatchObject({ user_id: "athlete-1", client: "native", code_ciphertext: null });
    expect(native.cookies).toEqual([]);
    const web = await start(provider, "athlete-token", { native: false });
    expect(backend.row(web.state)).toMatchObject({ client: "web" });
    expect(web.cookies).toEqual([expect.stringMatching(new RegExp(`^__Host-ot_oauth_${provider}=`))]);
  });

  it("opens the session for an open native state without the binding cookie", async () => {
    const { authorize, state } = await start(provider);
    const opened = await openSession(provider, authorize);
    expect(opened.status).toBe(302);
    expect(opened.headers.get("location")).toBe(authorize);
    expect(opened.headers.getSetCookie()).toEqual([`ot_auth_${provider}=${state}; Path=/api/${provider}/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("opens the address the server builds for the state, whatever else the passed address says", async () => {
    const { authorize } = await start(provider);
    const tampered = new URL(authorize);
    for (const [name, value] of [
      ["approval_prompt", "auto"], ["scope", "read"], ["client_id", "someone-else"],
      ["redirect_uri", "https://elsewhere.example/api/" + provider + "/callback"], ["prompt", "none"],
    ]) tampered.searchParams.set(name, value);
    const opened = await openSession(provider, tampered.href);
    expect(opened.status).toBe(302);
    expect(opened.headers.get("location")).toBe(authorize);
  });

  it("refuses to open a web, unknown, expired or already returned state, and sets no cookie", async () => {
    const web = await start(provider, "athlete-token", { native: false });
    const unknown = web.authorize.replace(web.state, provider === "whoop" ? "zzzz9999" : "an-unknown-state-value");
    const expired = await start(provider);
    backend.row(expired.state).expires_at = new Date(Date.now() - 1000).toISOString();
    const returned = await signIn(provider);
    const returnedAuthorize = (await start(provider)).authorize.replace(/state=[^&]+/, "state=" + encodeURIComponent(returned.state));
    for (const authorize of [web.authorize, unknown, expired.authorize, returnedAuthorize]) {
      const response = await openSession(provider, authorize);
      expect(response.status).toBe(400);
      expect(response.headers.getSetCookie()).toEqual([]);
    }
  });

  it("keeps the code at the callback and returns to the app to confirm, without the code", async () => {
    const before = Date.now();
    const { state, landing, returned } = await signIn(provider);
    expect([...returned.keys()]).toEqual(["status", "provider", "state", "confirm"]);
    expect(returned.get("status")).toBe("confirm");
    expect(returned.get("provider")).toBe(provider);
    expect(returned.get("state")).toBe(state);
    expect(returned.get("confirm")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(landing.headers.get("location")).not.toContain("provider-code");
    const row = backend.row(state);
    expect(row.code_ciphertext).not.toContain("provider-code");
    expect(decryptSecret(row.code_ciphertext)).toBe("provider-code");
    expect(row.confirm_hash).toBe(sha256(returned.get("confirm")));
    expect(row.granted_scope).toBe(provider === "strava" ? "read,activity:read_all" : null);
    expect(Date.parse(row.expires_at) - before).toBeGreaterThanOrEqual(10 * 60 * 1000 - 1000);
    expect(Date.parse(row.expires_at) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    // Nothing is linked yet, and the session's cookies are cleared.
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
    expect(landing.headers.getSetCookie()).toEqual(expect.arrayContaining([
      expect.stringMatching(new RegExp(`^ot_auth_${provider}=; .*Max-Age=0`)),
      expect.stringMatching(new RegExp(`^__Host-ot_oauth_${provider}=; .*Max-Age=0`)),
    ]));
  });

  it("keeps the code even when the session lost its cookie, and only once", async () => {
    const { state } = await start(provider);
    const first = appResult(await callback(provider, state));
    expect(first.get("status")).toBe("confirm");
    const held = { ...backend.row(state) };
    const replay = await callback(provider, state, { code: "another-code" });
    expect(replay.headers.get("location")).toContain(`${provider}_error=state_token_mismatch`);
    expect(backend.row(state)).toEqual(held);
  });

  it("links for the athlete who started it, once", async () => {
    const { state, returned } = await signIn(provider);
    const response = await confirm(provider, "athlete-token", { state, confirm: returned.get("confirm") });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ connected: true });
    expect(backend.exchanges).toEqual([expect.objectContaining({ provider, code: "provider-code" })]);
    if (provider !== "strava") expect(backend.exchanges[0].redirectUri).toBe(`${origin}/api/${provider}/callback`);
    expect(backend.linked).toEqual([expect.objectContaining({ user_id: "athlete-1", provider })]);
    if (provider === "strava") expect(backend.linked[0].scopes_granted).toEqual(["read", "activity:read_all"]);
    // The link names the provider account it was made with.
    expect(backend.account("athlete-1", provider).provider_user_id).toBe("account-provider-code");
    expect(backend.row(state)).toBeNull();

    const again = await confirm(provider, "athlete-token", { state, confirm: returned.get("confirm") });
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "state_expired" });
    expect(backend.exchanges).toHaveLength(1);
    expect(backend.linked).toHaveLength(1);
  });

  it("refuses another athlete with the right token and deletes the code", async () => {
    const { state, returned } = await signIn(provider);
    const response = await confirm(provider, "victim-token", { state, confirm: returned.get("confirm") });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "state_token_mismatch" });
    expect(backend.row(state)).toBeNull();
    expect((await confirm(provider, "athlete-token", { state, confirm: returned.get("confirm") })).status).toBe(400);
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
  });

  it("needs the token the callback gave, and a session", async () => {
    const { state, returned } = await signIn(provider);
    for (const body of [{ state }, { state, confirm: "A".repeat(43) }, { state: "wrong-state-value", confirm: returned.get("confirm") }]) {
      const response = await confirm(provider, "athlete-token", body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "state_expired" });
    }
    const signedOut = await confirm(provider, null, { state, confirm: returned.get("confirm") });
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: "not_authenticated" });
    expect((await confirm(provider, "athlete-token", null, "GET")).status).toBe(405);
    expect(backend.linked).toEqual([]);
    // The code is still waiting for the right request.
    expect((await confirm(provider, "athlete-token", { state, confirm: returned.get("confirm") })).status).toBe(200);
  });

  it("expires ten minutes after the callback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state, returned } = await signIn(provider);
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
    const response = await confirm(provider, "athlete-token", { state, confirm: returned.get("confirm") });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "state_expired" });
    // The expired row is cleared away.
    expect(backend.row(state)).toBeNull();
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
  });

  it("ends the attempt when the server can't encrypt the code", async () => {
    const { authorize, state } = await start(provider);
    const opened = await openSession(provider, authorize);
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
    const returned = appResult(await callback(provider, state, { cookie: jar(opened) }));
    expect(Object.fromEntries(returned)).toEqual({ [provider + "_error"]: "token_storage_unconfigured" });
    expect(backend.row(state)).toBeNull();
    expect(backend.linked).toEqual([]);
  });
});

it("opens each provider's session only for that provider's state", async () => {
  const { state } = await start("oura");
  const asStrava = `https://www.strava.com/oauth/authorize?state=${state}&redirect_uri=${encodeURIComponent(origin + "/api/strava/callback")}`;
  expect((await openSession("strava", asStrava)).status).toBe(400);
});

describe.each(["whoop", "oura", "strava"])("someone else's %s connection", provider => {
  it("can't link the athlete who finishes it, or the person who started it", async () => {
    // The attacker starts a connection in the app and sends its session link
    // to the victim, whose browser opens it and signs in to the provider.
    const attacker = await start(provider, "attacker-token");
    const opened = await openSession(provider, attacker.authorize);
    expect(opened.headers.getSetCookie().some(cookie => cookie.includes("ot_oauth_"))).toBe(false);
    const landing = await callback(provider, attacker.state, { code: "victims-code", cookie: jar(opened) });
    // The token goes back to the victim's browser only. Without it the attacker can't confirm.
    const returned = appResult(landing);
    for (const body of [{ state: attacker.state }, { state: attacker.state, confirm: "A".repeat(43) }]) {
      expect((await confirm(provider, "attacker-token", body)).status).toBe(400);
    }
    // The victim's app, finding the return, confirms with the victim's session: refused, and the code is gone.
    const victim = await confirm(provider, "victim-token", { state: attacker.state, confirm: returned.get("confirm") });
    expect(victim.status).toBe(403);
    expect(await victim.json()).toEqual({ error: "state_token_mismatch" });
    expect(backend.row(attacker.state)).toBeNull();
    expect((await confirm(provider, "attacker-token", { state: attacker.state, confirm: returned.get("confirm") })).status).toBe(400);
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
  });

  it("started on the web can't be opened in the app's session or kept at the callback", async () => {
    const attacker = await start(provider, "attacker-token", { native: false });
    expect((await openSession(provider, attacker.authorize)).status).toBe(400);
    const landing = await callback(provider, attacker.state, { code: "victims-code" });
    expect(landing.headers.get("location")).toContain(`${provider}_error=state_token_mismatch`);
    expect(backend.row(attacker.state)).toMatchObject({ client: "web", code_ciphertext: null });
    expect(backend.exchanges).toEqual([]);
    expect(backend.linked).toEqual([]);
  });
});

describe("returning to the app", () => {
  const state = "abcd1234";
  const request = cookie => new Request(origin + "/api/whoop/callback?code=c&state=" + state, { headers: { cookie } });

  it("clears both cookies when a result returns to the app", () => {
    const result = finishNativeProvider(request("ot_auth_whoop=" + state), new Response(null, { status: 302, headers: { location: "/?whoop=connected#/settings" } }), "whoop");
    expect(result.headers.get("location")).toBe(APP_RETURN + "whoop=connected");
    const cookies = result.headers.getSetCookie();
    expect(cookies).toContain("__Host-ot_oauth_whoop=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
    expect(cookies.some(cookie => cookie.startsWith("ot_auth_whoop=;"))).toBe(true);
  });

  it("passes a kept code's return through unchanged, with or without the session cookie", () => {
    const held = new Response(null, { status: 302, headers: { location: APP_RETURN + "status=confirm&provider=whoop&state=" + state + "&confirm=t" } });
    for (const cookie of ["", "ot_auth_whoop=" + state]) {
      expect(finishNativeProvider(request(cookie), held, "whoop").headers.get("location")).toBe(held.headers.get("location"));
    }
  });
});

// What a connected_accounts row links: the account, the provider account and
// the tokens (the ciphertexts change whenever a refresh saves them again).
const linkOf = row => row && {
  user_id: row.user_id, provider: row.provider, provider_user_id: row.provider_user_id, status: row.status,
  access: decryptSecret(row.access_token_ciphertext), refresh: decryptSecret(row.refresh_token_ciphertext),
};

const useBackend = options => {
  backend = oauthBackend(options);
  vi.stubGlobal("fetch", backend.fetch);
};

// A web connection finished in the browser that started it.
async function connectOnWeb(provider, token, code) {
  const web = await start(provider, token, { native: false });
  const cookie = web.cookies.map(item => item.split(";")[0]).join("; ");
  return (await callback(provider, web.state, { code, cookie })).headers.get("location");
}

// The ovt-provider scheme isn't tied to this app: another app on the same
// iPhone can register it and receive the return of a connection someone else
// started, once the athlete has signed in to the provider (_native-oauth.js).
describe.each(["whoop", "oura", "strava"])("%s return received by another app on the athlete's iPhone", provider => {
  const sessions = { "attacker-token": "attacker-1", "victim-token": "victim-1" };

  // The attacker starts a connection in their own app and sends the athlete
  // its link. The athlete signs in, the other app receives the return and
  // passes it on, and the attacker confirms with their own session.
  async function intercept(athletesCode) {
    const attacker = await start(provider, "attacker-token");
    const link = new URL(attacker.authorize);
    link.searchParams.set("approval_prompt", "auto");
    const opened = await openSession(provider, link.href);
    expect(opened.headers.get("location")).toBe(attacker.authorize);
    const received = appResult(await callback(provider, attacker.state, { code: athletesCode, cookie: jar(opened) }));
    return confirm(provider, "attacker-token", { state: received.get("state"), confirm: received.get("confirm") });
  }

  it("can't take over a provider account the athlete already linked", async () => {
    useBackend({ sessions, accounts: { "athletes-code": "athletes-account", "athletes-next-code": "athletes-account" } });
    expect((await connectInApp(provider, "victim-token", "athletes-code")).status).toBe(200);
    const before = structuredClone(backend.account("victim-1", provider));

    const response = await intercept("athletes-next-code");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "state_token_mismatch" });
    // Nothing changes for the athlete and nothing links for the attacker.
    // Nothing is revoked at the provider either, which would end the athlete's own link.
    expect(linkOf(backend.account("victim-1", provider))).toEqual(linkOf(before));
    expect(backend.account("attacker-1", provider)).toBeNull();
    // (Oura and WHOOP check the athlete's link with a token refresh, which saves the tokens again.)
    expect(backend.linked.filter(record => record.user_id !== "victim-1")).toEqual([]);
    expect(backend.linked.filter(record => "provider_user_id" in record)).toHaveLength(1);
    expect(backend.revocations).toEqual([]);
  });

  it("KNOWN RESIDUAL RISK: links a provider account linked nowhere yet to whoever started the connection", async () => {
    // Only an https callback on an Associated Domain closes this
    // (_native-oauth.js). This records today's behaviour so the gap stays visible.
    useBackend({ sessions, accounts: { "athletes-code": "athletes-account" } });
    const response = await intercept("athletes-code");
    expect(response.status).toBe(200);
    expect(backend.account("attacker-1", provider)).toMatchObject({ provider_user_id: "athletes-account" });
    expect(backend.account("victim-1", provider)).toBeNull();
  });
});

describe.each(["whoop", "oura", "strava"])("a %s account links to one 0VERTRAINED account", provider => {
  const sessions = { "athlete-token": "athlete-1", "other-token": "other-1" };

  it("reconnects for the athlete who holds it, in the app or on the web", async () => {
    useBackend({ sessions, accounts: { first: "one-account", second: "one-account", third: "one-account" } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    expect((await connectInApp(provider, "athlete-token", "second")).status).toBe(200);
    expect(await connectOnWeb(provider, "athlete-token", "third")).not.toMatch(/_error=/);
    expect(backend.linked).toHaveLength(3);
    expect([...backend.connected.values()]).toEqual([expect.objectContaining({ user_id: "athlete-1", provider_user_id: "one-account" })]);
  });

  it("refuses it to another athlete on the web too, and the holder keeps it", async () => {
    useBackend({ sessions, accounts: { first: "one-account", second: "one-account" } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    const before = structuredClone(backend.account("athlete-1", provider));
    expect(await connectOnWeb(provider, "other-token", "second")).toContain(`${provider}_error=state_token_mismatch`);
    expect(linkOf(backend.account("athlete-1", provider))).toEqual(linkOf(before));
    expect(backend.account("other-1", provider)).toBeNull();
    expect(backend.revocations).toEqual([]);
  });

  it("refuses an app connection whose provider account isn't named, and links it on the web", async () => {
    useBackend({ sessions, accounts: { unnamed: null } });
    const app = await connectInApp(provider, "athlete-token", "unnamed");
    expect(app.status).toBe(502);
    // Oura refuses the read with 403 when Personal info was turned off, and says so.
    expect(await app.json()).toEqual({ error: provider === "oura" ? "oura_personal_scope_missing" : "connection_failed" });
    expect(backend.linked).toEqual([]);
    // The web callback links only in the browser that started the connection.
    expect(await connectOnWeb(provider, "athlete-token", "unnamed")).not.toMatch(/_error=/);
    expect(backend.account("athlete-1", provider)).toHaveProperty("provider_user_id", null);
  });

  it("records that a reconnect named no account, so the account it named before can link elsewhere", async () => {
    useBackend({ sessions, accounts: { first: "one-account", unnamed: null, second: "one-account" } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    expect(backend.account("athlete-1", provider).provider_user_id).toBe("one-account");
    // The provider doesn't say whose account the new tokens are for.
    expect(await connectOnWeb(provider, "athlete-token", "unnamed")).not.toMatch(/_error=/);
    expect(backend.linked.at(-1)).toHaveProperty("provider_user_id", null);
    expect(backend.account("athlete-1", provider).provider_user_id).toBeNull();
    expect(await connectOnWeb(provider, "other-token", "second")).not.toMatch(/_error=/);
    expect(backend.account("other-1", provider).provider_user_id).toBe("one-account");
  });

  it.runIf(provider === "whoop")("connects a new WHOOP member who has no cycles yet in the app", async () => {
    useBackend({ sessions, accounts: { "new-strap": WHOOP_NO_CYCLES } });
    const app = await connectInApp(provider, "athlete-token", "new-strap");
    expect(app.status).toBe(200);
    expect(await app.json()).toEqual({ connected: true });
    expect(backend.account("athlete-1", provider)).toHaveProperty("provider_user_id", null);
  });

  it("refuses rather than guesses when the accounts can't be checked", async () => {
    useBackend({ sessions });
    const fetchBackend = backend.fetch;
    vi.stubGlobal("fetch", vi.fn((input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === "/rest/v1/connected_accounts" && (init.method || "GET") === "GET") return Promise.resolve(new Response(null, { status: 503 }));
      return fetchBackend(input, init);
    }));
    const app = await connectInApp(provider, "athlete-token", "provider-code");
    expect(await app.json()).toEqual({ error: "connection_failed" });
    expect(await connectOnWeb(provider, "athlete-token", "provider-code")).toContain(`${provider}_error=connection_failed`);
    expect(backend.linked).toEqual([]);
  });
});

// personal_info names the Oura account an app connection links.
describe("Oura's Personal info in an app connection", () => {
  const sessions = { "athlete-token": "athlete-1" };

  // Oura answers 403 when the token lacks the personal scope and when the
  // athlete's Oura Membership isn't active; the app's line names both.
  it("says Personal info was off or the membership isn't active when Oura refuses the read with 403, and links nothing", async () => {
    useBackend({ sessions, identityStatuses: { "no-personal": [403] } });
    const app = await connectInApp("oura", "athlete-token", "no-personal");
    expect(app.status).toBe(502);
    expect(await app.json()).toEqual({ error: "oura_personal_scope_missing" });
    expect(backend.identityReads).toEqual(["no-personal"]);
    expect(backend.linked).toEqual([]);
  });

  // A 401 is a token Oura doesn't accept, whatever the athlete granted.
  it("says the connection failed when Oura answers 401, and links nothing", async () => {
    useBackend({ sessions, identityStatuses: { "bad-token": [401] } });
    const app = await connectInApp("oura", "athlete-token", "bad-token");
    expect(app.status).toBe(502);
    expect(await app.json()).toEqual({ error: "connection_failed" });
    expect(backend.identityReads).toEqual(["bad-token"]);
    expect(backend.linked).toEqual([]);
  });

  it.each([429, 500, 503])("reads it once more after a %i and links the account it names", async status => {
    useBackend({ sessions, identityStatuses: { busy: [status] } });
    const app = await connectInApp("oura", "athlete-token", "busy");
    expect(await app.json()).toEqual({ connected: true });
    expect(backend.identityReads).toEqual(["busy", "busy"]);
    expect(backend.account("athlete-1", "oura").provider_user_id).toBe("account-busy");
  });

  it("still refuses a connection Oura can't name on the second read", async () => {
    useBackend({ sessions, identityStatuses: { down: [503, 502] } });
    const app = await connectInApp("oura", "athlete-token", "down");
    expect(await app.json()).toEqual({ error: "connection_failed" });
    expect(backend.identityReads).toEqual(["down", "down"]);
    expect(backend.linked).toEqual([]);
  });

  it("links on the web when Personal info is off, as before", async () => {
    useBackend({ sessions, identityStatuses: { "no-personal": [403] } });
    expect(await connectOnWeb("oura", "athlete-token", "no-personal")).not.toMatch(/_error=/);
    expect(backend.account("athlete-1", "oura")).toHaveProperty("provider_user_id", null);
  });
});

const sync = (provider, token) => handlers[provider](new Request(`${origin}/api/${provider}/sync`, {
  method: "POST", headers: { authorization: `Bearer ${token}` },
}));

// A link saved without its provider account isn't covered by the one-account
// rule. A later sync that reads the account's records names it.
describe("a link saved without its provider account", () => {
  const sessions = { "athlete-token": "athlete-1", "other-token": "other-1" };

  it("records the WHOOP member once a sync reads their first cycle, and then refuses them to anyone else", async () => {
    const accounts = { "new-strap": WHOOP_NO_CYCLES };
    useBackend({ sessions, accounts });
    expect((await connectInApp("whoop", "athlete-token", "new-strap")).status).toBe(200);
    expect(backend.account("athlete-1", "whoop").provider_user_id).toBeNull();
    accounts["new-strap"] = "member-7";
    expect((await sync("whoop", "athlete-token")).status).toBe(200);
    expect(backend.account("athlete-1", "whoop").provider_user_id).toBe("member-7");

    accounts["their-code"] = "member-7";
    const intercepted = await connectInApp("whoop", "other-token", "their-code");
    expect(await intercepted.json()).toEqual({ error: "state_token_mismatch" });
    expect(backend.account("other-1", "whoop")).toBeNull();
  });

  it("records the WHOOP member from recovery and sleep when WHOOP refuses the cycle read", async () => {
    useBackend({ sessions, accounts: { "no-cycles": null }, whoopRecords: { "no-cycles": "member-9" } });
    expect(await connectOnWeb("whoop", "athlete-token", "no-cycles")).not.toMatch(/_error=/);
    expect(backend.account("athlete-1", "whoop").provider_user_id).toBe("member-9");
  });

  it("records the WHOOP member from the hourly prefetch", async () => {
    // WHOOP doesn't answer the connection's identity read or its first sync.
    useBackend({ sessions, identityStatuses: { flaky: [503, 503] } });
    expect(await connectOnWeb("whoop", "athlete-token", "flaky")).not.toMatch(/_error=/);
    expect(backend.account("athlete-1", "whoop").provider_user_id).toBeNull();
    const response = await prefetch(new Request(origin + "/.netlify/functions/wearable-prefetch"));
    expect((await response.json()).whoop).toMatchObject({ attempted: 1 });
    expect(backend.account("athlete-1", "whoop").provider_user_id).toBe("account-flaky");
  });

  it.each([
    ["a sync", () => sync("oura", "athlete-token")],
    ["the scheduled sync", () => oura(new Request(origin + "/api/oura/sync", {
      method: "POST", headers: { authorization: "Bearer sync-secret" }, body: JSON.stringify({ user_id: "athlete-1", days: 3 }),
    }))],
    ["oura-sync", () => ouraSync(new Request(origin + "/.netlify/functions/oura-sync", {
      method: "POST", headers: { authorization: "Bearer sync-secret" }, body: JSON.stringify({ user_id: "athlete-1" }),
    }))],
  ])("records the Oura user from personal_info on %s", async (_name, run) => {
    vi.stubEnv("OURA_SYNC_SECRET", "sync-secret");
    // Oura doesn't answer either of the connection's identity reads.
    useBackend({ sessions, identityStatuses: { flaky: [503, 503] } });
    expect(await connectOnWeb("oura", "athlete-token", "flaky")).not.toMatch(/_error=/);
    expect(backend.account("athlete-1", "oura").provider_user_id).toBeNull();
    expect((await run()).status).toBe(200);
    expect(backend.account("athlete-1", "oura").provider_user_id).toBe("account-flaky");
  });

  it.each(["whoop", "oura"])("leaves a %s link unnamed when another account holds the account, and logs it", async provider => {
    useBackend({ sessions, accounts: { first: "one-account", flaky: "one-account" }, identityStatuses: { flaky: [503, 503] } });
    expect((await connectInApp(provider, "other-token", "first")).status).toBe(200);
    const holder = structuredClone(backend.account("other-1", provider));
    expect(await connectOnWeb(provider, "athlete-token", "flaky")).not.toMatch(/_error=/);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await sync(provider, "athlete-token")).status).toBe(200);
    expect(warn).toHaveBeenCalledWith(`Not recording the ${provider} account on a link: another account here holds it`);
    warn.mockRestore();
    expect(backend.account("athlete-1", provider).provider_user_id).toBeNull();
    expect(backend.account("other-1", provider)).toEqual(holder);
  });

  it.each(["whoop", "oura"])("leaves a %s link that names its account alone", async provider => {
    useBackend({ sessions });
    expect((await connectInApp(provider, "athlete-token", "named")).status).toBe(200);
    const reads = backend.identityReads.length;
    backend.fetch.mockClear();
    expect((await sync(provider, "athlete-token")).status).toBe(200);
    const writes = backend.fetch.mock.calls.filter(([input, init]) => String(input).includes("/connected_accounts") && init?.method === "PATCH");
    expect(writes).toEqual([]);
    if (provider === "oura") expect(backend.identityReads).toHaveLength(reads);
    expect(backend.account("athlete-1", provider).provider_user_id).toBe("account-named");
  });
});

const status = (provider, token) => handlers[provider](new Request(`${origin}/api/${provider}/status`, {
  headers: { authorization: `Bearer ${token}` },
}));

// These tests run timers and Date on a fake clock; settle() moves it on until
// the work is done. The provider's and the database's answers are promises
// and arrive as the test lets them.
const fakeClock = () => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); };
async function settle(work, { step = 50 } = {}) {
  let done = false;
  const outcome = Promise.resolve(work).then(value => ({ value }), error => ({ error })).finally(() => { done = true; });
  for (let steps = 0; !done; steps += 1) {
    if (steps > 4000) throw new Error("the work never settled");
    await vi.advanceTimersByTimeAsync(step);
    await new Promise(resolve => setImmediate(resolve));
  }
  const { value, error } = await outcome;
  if (error) throw error;
  return value;
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const expire = (userId, provider) => { backend.account(userId, provider).expires_at = new Date(Date.now() - 1000).toISOString(); };
const disconnectEvents = userId => backend.fetch.mock.calls
  .filter(([input, init]) => String(input).includes("/wearable_sync_events") && init?.method === "POST")
  .map(([, init]) => JSON.parse(init.body))
  .filter(event => event.user_id === userId && event.event_type === "disconnect");
// The fetch the functions see: the backend, plus `watch(input, init, response)`.
function watchFetch(watch) {
  const fetchBackend = backend.fetch;
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const response = await fetchBackend(input, init);
    watch(String(input), init, response);
    return response;
  }));
}
const refusedRefresh = (url, response) => /oauth2?\/token$/.test(url) && response.status === 400;

// Strava ends a dead link through its deauthorization webhook. Oura and WHOOP
// don't, so a connection checks whether the holder's link still works.
describe.each(["whoop", "oura"])("a %s account linked to an account whose tokens no longer work", provider => {
  const sessions = { "athlete-token": "athlete-1", "other-token": "other-1" };
  const accounts = { first: "one-account", second: "one-account" };
  beforeEach(fakeClock);

  it.each([400, 401, 403])("is released to the athlete connecting it when the provider says with %i that the holder's grant is gone", async refused => {
    useBackend({ sessions, accounts, refreshStatus: { first: refused } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    const app = await settle(connectInApp(provider, "other-token", "second"));
    expect(await app.json()).toEqual({ connected: true });
    expect(backend.refreshes).toEqual([{ provider, code: "first" }]);
    expect(backend.account("other-1", provider)).toMatchObject({ provider_user_id: "one-account", status: "connected" });
    // The holder's link is gone, and their Settings says so.
    expect(backend.account("athlete-1", provider)).toBeNull();
    expect(disconnectEvents("athlete-1")).toEqual([expect.objectContaining({ message: expect.stringMatching(/no longer accepts/) })]);
    expect(await (await status(provider, "athlete-token")).json()).toMatchObject({ connected: false });
    expect(backend.revocations).toEqual([]);
  });

  it("releases the link as soon as the holder's own refresh is refused, without waiting", async () => {
    useBackend({ sessions, accounts, refreshStatus: { first: 400 } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    let refusedAt = null;
    let deletedAt = null;
    watchFetch((url, init, response) => {
      if (refusedRefresh(url, response)) refusedAt = Date.now();
      if (url.includes("/connected_accounts") && init.method === "DELETE") deletedAt = Date.now();
    });
    expect(await (await settle(connectInApp(provider, "other-token", "second"))).json()).toEqual({ connected: true });
    expect(deletedAt - refusedAt).toBeLessThan(1000);
  });

  it("is refused, and the holder keeps the tokens the refresh rotated, while the provider accepts them", async () => {
    useBackend({ sessions, accounts });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    const before = structuredClone(backend.account("athlete-1", provider));
    expect(await connectOnWeb(provider, "other-token", "second")).toContain(`${provider}_error=state_token_mismatch`);
    expect(backend.refreshes).toEqual([{ provider, code: "first" }]);
    // The refresh saved the holder's tokens over the ones it spent, and left the link as it was.
    expect(backend.linked).toHaveLength(1);
    expect(backend.account("athlete-1", provider).refresh_token_ciphertext).not.toBe(before.refresh_token_ciphertext);
    expect(linkOf(backend.account("athlete-1", provider))).toEqual(linkOf(before));
    expect(backend.account("athlete-1", provider).refresh_started_at).toBeNull();
    expect(backend.account("other-1", provider)).toBeNull();
  });

  it.each([429, 500, 503])("is refused with connection_failed when the holder's refresh fails with %i", async failed => {
    useBackend({ sessions, accounts, refreshStatus: { first: failed } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    const before = structuredClone(backend.account("athlete-1", provider));
    const app = await settle(connectInApp(provider, "other-token", "second"));
    expect(app.status).toBe(502);
    expect(await app.json()).toEqual({ error: "connection_failed" });
    // The refresh freed the lease it took.
    expect(backend.account("athlete-1", provider)).toEqual(before);
    expect(backend.account("other-1", provider)).toBeNull();
  });

  // Only invalid_grant says the athlete's grant is gone. invalid_client is
  // this app's own client being refused, and a refusal that says nothing
  // can't be told apart from it.
  it.each([
    [401, { error: "invalid_client" }],
    [400, { error: "invalid_request" }],
    [400, "Bad Request"],
  ])("is refused with connection_failed, and nothing released, when the provider answers %i %j", async (refused, body) => {
    useBackend({ sessions, accounts, refreshStatus: { first: refused }, refreshBodies: { first: body } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    const before = structuredClone(backend.account("athlete-1", provider));
    const app = await settle(connectInApp(provider, "other-token", "second"));
    expect(await app.json()).toEqual({ error: "connection_failed" });
    expect(backend.account("athlete-1", provider)).toEqual(before);
    expect(backend.account("other-1", provider)).toBeNull();
    expect(disconnectEvents("athlete-1")).toEqual([]);
  });

  it("is refused when the holder reconnected while this refresh was refused", async () => {
    useBackend({ sessions, accounts, refreshStatus: { first: 400 } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    watchFetch((url, init) => {
      // The holder's reconnect saved new tokens while the provider refused this refresh.
      if (String(init.body || "").includes("grant_type=refresh_token")) {
        const holder = backend.account("athlete-1", provider);
        holder.updated_at = new Date(Date.parse(holder.updated_at) + 1000).toISOString();
      }
    });
    const app = await settle(connectInApp(provider, "other-token", "second"));
    expect(await app.json()).toEqual({ error: "connection_failed" });
    expect(backend.account("athlete-1", provider)).toMatchObject({ provider_user_id: "one-account" });
    expect(backend.account("other-1", provider)).toBeNull();
  });

  it("looks the holders up again after a release, and refuses the account to another link that still works", async () => {
    useBackend({ sessions, accounts, refreshStatus: { first: 400 } });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    // A second link naming the same account, left by an earlier race.
    const now = new Date().toISOString();
    backend.connected.set("athlete-2|" + provider, {
      user_id: "athlete-2", provider, provider_user_id: "one-account", status: "connected",
      access_token_ciphertext: encryptSecret("access-third"), refresh_token_ciphertext: encryptSecret("refresh-third"),
      expires_at: now, scopes_granted: [], updated_at: now, refresh_started_at: null,
    });
    const app = await settle(connectInApp(provider, "other-token", "second"));
    expect(await app.json()).toEqual({ error: "state_token_mismatch" });
    expect(backend.refreshes).toEqual([{ provider, code: "first" }, { provider, code: "third" }]);
    expect(backend.account("athlete-1", provider)).toBeNull();
    expect(backend.account("athlete-2", provider)).toMatchObject({ provider_user_id: "one-account" });
    expect(backend.account("other-1", provider)).toBeNull();
  });

  // Until migration_v43 adds refresh_started_at, refreshes run without a
  // lease, so a refusal may have lost to another refresh and nothing is released.
  it("keeps refreshing, and releases nothing, before migration_v43 adds the refresh lease", async () => {
    useBackend({ sessions, accounts, refreshStatus: {}, leaseColumn: false });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    expire("athlete-1", provider);
    expect(await (await settle(status(provider, "athlete-token"))).json()).toMatchObject({ connected: true, isExpired: false });
    expect(backend.refreshes).toEqual([{ provider, code: "first" }]);

    useBackend({ sessions, accounts, refreshStatus: { first: 400 }, leaseColumn: false });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    const app = await settle(connectInApp(provider, "other-token", "second"));
    expect(await app.json()).toEqual({ error: "connection_failed" });
    expect(backend.account("athlete-1", provider)).toMatchObject({ provider_user_id: "one-account" });
    expect(backend.account("other-1", provider)).toBeNull();
  });
});

// Oura and WHOOP refresh tokens are single-use: when two refreshes of one link
// overlap, the provider refuses the second with the same invalid_grant a dead
// link gets. A refresh holds the link's refresh lease while it spends the
// token and saves the answer, so a second refresh spends nothing meanwhile,
// and a connection checking the holder's link never takes a refresh under way
// for a dead link. A refresh never puts back a link released or disconnected
// while it ran.
describe.each(["whoop", "oura"])("a %s link refreshed by two requests at once", provider => {
  const sessions = { "athlete-token": "athlete-1", "other-token": "other-1", "attacker-token": "attacker-1" };
  const accounts = { first: "one-account", second: "one-account", third: "one-account" };
  beforeEach(fakeClock);

  // The provider answers the first refresh of the holder's token only when
  // the test lets it (held.release), or never.
  function useSingleUseProvider() {
    const held = { seen: deferred(), gate: deferred() };
    let holding = true;
    useBackend({
      sessions, accounts, singleUseRefresh: true,
      onRefresh: ({ token }) => {
        if (!holding || token !== "refresh-first") return null;
        holding = false;
        held.seen.resolve();
        return held.gate.promise;
      },
    });
    return { seen: held.seen.promise, release: () => held.gate.resolve() };
  }
  async function holderConnects() {
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    expect(linkOf(backend.account("athlete-1", provider))).toMatchObject({ provider_user_id: "one-account", refresh: "refresh-first" });
    expire("athlete-1", provider);
  }
  const confirmBody = ({ state, returned }) => ({ state, confirm: returned.get("confirm") });
  // The holder keeps its link, named, with tokens the provider accepts.
  function expectHolderKeepsTheLink() {
    const holder = linkOf(backend.account("athlete-1", provider));
    expect(holder).toMatchObject({ provider_user_id: "one-account", status: "connected" });
    expect(backend.validRefreshTokens.has(holder.refresh)).toBe(true);
    expect(backend.account("athlete-1", provider).refresh_started_at).toBeNull();
    expect(disconnectEvents("athlete-1")).toEqual([]);
  }
  const spentAtProvider = () => backend.refreshes.filter(refresh => refresh.code === "first").length;

  it("spends the refresh token once when two refreshes of the link overlap, and the link keeps working", async () => {
    const provider$ = useSingleUseProvider();
    await holderConnects();
    // Settings is open on two devices: both statuses find the token expired.
    const one = status(provider, "athlete-token");
    await provider$.seen;
    const two = await (await settle(status(provider, "athlete-token"))).json();
    expect(two).toMatchObject({ connected: true, isExpired: false, syncStatus: "refresh_pending" });
    provider$.release();
    expect(await (await settle(one)).json()).toMatchObject({ connected: true, isExpired: false });
    expect(spentAtProvider()).toBe(1);
    expectHolderKeepsTheLink();
    // The lease went with the save, so the next refresh runs at once.
    expire("athlete-1", provider);
    expect(await (await settle(status(provider, "athlete-token"))).json()).toMatchObject({ connected: true, isExpired: false });
    expectHolderKeepsTheLink();
  });

  it("keeps the holder's link when its own refresh is under way while another account's connection checks it", async () => {
    const provider$ = useSingleUseProvider();
    await holderConnects();
    const pending = await signIn(provider, "other-token", { code: "second" });

    // The holder opens Settings: status spends refresh-first.
    const holderStatus = status(provider, "athlete-token");
    await provider$.seen;
    // Meanwhile another account confirms. Its check of the holder finds the
    // holder's refresh under way and spends nothing.
    expect(await (await settle(confirm(provider, "other-token", confirmBody(pending)))).json()).toEqual({ error: "connection_failed" });
    expect(spentAtProvider()).toBe(1);
    provider$.release();
    expect(await (await settle(holderStatus)).json()).toMatchObject({ connected: true, isExpired: false });

    expectHolderKeepsTheLink();
    expect(backend.account("other-1", provider)).toBeNull();
  });

  it("refuses both of two simultaneous confirms by one account, each checking the holder with the same refresh token", async () => {
    const provider$ = useSingleUseProvider();
    await holderConnects();
    const a = await signIn(provider, "attacker-token", { code: "second" });
    const b = await signIn(provider, "attacker-token", { code: "third" });

    const first = confirm(provider, "attacker-token", confirmBody(a));
    await provider$.seen;
    const second = await settle(confirm(provider, "attacker-token", confirmBody(b)));
    provider$.release();
    const one = await settle(first);
    expect(await one.json()).toEqual({ error: "state_token_mismatch" });
    expect(await second.json()).toEqual({ error: "connection_failed" });
    expect(spentAtProvider()).toBe(1);
    expectHolderKeepsTheLink();
    expect(backend.account("attacker-1", provider)).toBeNull();
  });

  it.runIf(provider === "whoop")("keeps the holder's link when the hourly prefetch's refresh is under way while another account's connection checks it", async () => {
    const provider$ = useSingleUseProvider();
    await holderConnects();
    const pending = await signIn(provider, "other-token", { code: "second" });

    const run = prefetch(new Request(origin + "/.netlify/functions/wearable-prefetch", { method: "POST" }));
    await provider$.seen;
    expect(await (await settle(confirm(provider, "other-token", confirmBody(pending)))).json()).toEqual({ error: "connection_failed" });
    provider$.release();
    expect((await (await settle(run)).json()).whoop).toMatchObject({ attempted: 1, failed: 0 });

    expectHolderKeepsTheLink();
    expect(backend.account("other-1", provider)).toBeNull();
  });

  it("keeps the holder's link when its own refresh is answered but slow to save while another account's connection checks it", async () => {
    // The holder's refresh is answered, but its save reaches the database
    // late (a slow database, or a function suspended in between).
    const provider$ = useSingleUseProvider();
    await holderConnects();
    const pending = await signIn(provider, "other-token", { code: "second" });
    provider$.release();
    const saveSeen = deferred();
    const saveGate = deferred();
    const fetchBackend = vi.mocked(globalThis.fetch);
    vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
      const url = String(input);
      const save = url.includes("/connected_accounts") && init.method === "PATCH" && String(init.body).includes("access_token_ciphertext");
      if (save && url.includes("user_id=eq.athlete-1")) {
        saveSeen.resolve();
        await saveGate.promise;
      }
      return fetchBackend(input, init);
    }));

    const holderStatus = status(provider, "athlete-token");
    await saveSeen.promise;
    const otherRes = await settle(confirm(provider, "other-token", confirmBody(pending)));
    expect(await otherRes.json()).toEqual({ error: "connection_failed" });
    saveGate.resolve();
    expect(await (await settle(holderStatus)).json()).toMatchObject({ connected: true, isExpired: false });

    expect(spentAtProvider()).toBe(1);
    expectHolderKeepsTheLink();
    expect(backend.account("other-1", provider)).toBeNull();
  });

  it("releases the link once the holder's own refresh has given up on an answer, and the late answer can't save", async () => {
    const provider$ = useSingleUseProvider();
    await holderConnects();
    const pending = await signIn(provider, "other-token", { code: "second" });
    const retry = await signIn(provider, "other-token", { code: "third" });

    // The provider spends refresh-first and doesn't answer the holder.
    const holderStatus = status(provider, "athlete-token");
    await provider$.seen;
    // While the holder's refresh waits, its link isn't released.
    expect(await (await settle(confirm(provider, "other-token", confirmBody(pending)))).json()).toEqual({ error: "connection_failed" });
    expect(backend.account("athlete-1", provider)).toMatchObject({ provider_user_id: "one-account" });
    // After TOKEN_REFRESH_TIMEOUT_MS the holder gives up with no token
    // stored, so the link can't refresh again and is dead.
    expect(await (await settle(holderStatus, { step: 1000 })).json()).toMatchObject({ syncStatus: "refresh_pending" });
    expect(await (await settle(confirm(provider, "other-token", confirmBody(retry)))).json()).toEqual({ connected: true });
    provider$.release();
    await settle(Promise.resolve());
    expect(backend.account("athlete-1", provider)).toBeNull();
    expect(backend.account("other-1", provider)).toMatchObject({ provider_user_id: "one-account" });
  });

  it("releases the link once a lease left by a refresh that never finished has lapsed", async () => {
    useBackend({ sessions, accounts, singleUseRefresh: true });
    await holderConnects();
    // The holder's function ended mid-refresh: the provider spent
    // refresh-first, and the lease was never freed.
    backend.validRefreshTokens.delete("refresh-first");
    backend.account("athlete-1", provider).refresh_started_at = new Date().toISOString();
    const pending = await signIn(provider, "other-token", { code: "second" });
    expect(await (await settle(confirm(provider, "other-token", confirmBody(pending)))).json()).toEqual({ error: "connection_failed" });
    expect(backend.refreshes).toEqual([]);

    await vi.advanceTimersByTimeAsync(REFRESH_LEASE_MS);
    const retry = await signIn(provider, "other-token", { code: "third" });
    expect(await (await settle(confirm(provider, "other-token", confirmBody(retry)))).json()).toEqual({ connected: true });
    expect(backend.account("athlete-1", provider)).toBeNull();
    expect(backend.account("other-1", provider)).toMatchObject({ provider_user_id: "one-account" });
  });

  it("frees the lease when a refresh fails, so the next one runs at once", async () => {
    const refreshStatus = { first: 503 };
    useBackend({ sessions, accounts, refreshStatus });
    await holderConnects();
    expect(await (await settle(status(provider, "athlete-token"))).json()).toMatchObject({ isExpired: false, syncStatus: "refresh_pending" });
    delete refreshStatus.first;
    expect(await (await settle(status(provider, "athlete-token"))).json()).toMatchObject({ connected: true, isExpired: false });
    expect(backend.refreshes).toHaveLength(2);
    expect(backend.account("athlete-1", provider).refresh_started_at).toBeNull();
  });
});

// A refresh token is spent as the provider answers, so a refresh that gave up
// on an answer still coming would leave the link dead. A refresh waits for
// the answer as long as its function runs: Netlify ends a synchronous
// function after 60 seconds and a scheduled one after 30.
describe.each(["whoop", "oura"])("a %s refresh the provider answers slowly", provider => {
  beforeEach(fakeClock);

  const paths = [
    ["status", 6_000, () => status(provider, "athlete-token")],
    ["status", 55_000, () => status(provider, "athlete-token")],
    ["a sync", 55_000, () => sync(provider, "athlete-token")],
    ...(provider === "whoop"
      ? [["the hourly prefetch", 25_000, () => prefetch(new Request(origin + "/.netlify/functions/wearable-prefetch", { method: "POST" }))]]
      : [["oura-sync", 55_000, () => ouraSync(new Request(origin + "/.netlify/functions/oura-sync", {
        method: "POST", headers: { authorization: "Bearer sync-secret" }, body: JSON.stringify({ user_id: "athlete-1" }),
      }))]]),
  ];
  it.each(paths)("keeps the link when %s's refresh is answered after %i ms", async (_path, delay, run) => {
    vi.stubEnv("OURA_SYNC_SECRET", "sync-secret");
    let slow = false;
    useBackend({
      sessions: { "athlete-token": "athlete-1" }, singleUseRefresh: true,
      // The provider spends the refresh token at once and answers later.
      onRefresh: () => (slow ? new Promise(resolve => setTimeout(resolve, delay)) : null),
    });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    expire("athlete-1", provider);

    slow = true;
    expect((await settle(run())).status).toBe(200);
    slow = false;
    const stored = linkOf(backend.account("athlete-1", provider));
    expect(stored.refresh).not.toBe("refresh-first");
    expect(backend.validRefreshTokens.has(stored.refresh)).toBe(true);

    // The next refresh (an hour later, the prefetch or the athlete's Settings) works.
    expire("athlete-1", provider);
    expect(await (await settle(status(provider, "athlete-token"))).json()).toMatchObject({ connected: true, isExpired: false });
  });
});

// A refresh that the athlete's disconnect overtakes saves nothing: it would
// otherwise put back the link, and the hourly sync would keep reading it.
describe.each([
  ["whoop", "status", () => status("whoop", "athlete-token")],
  ["whoop", "a sync", () => sync("whoop", "athlete-token")],
  ["whoop", "the hourly prefetch", () => prefetch(new Request(origin + "/.netlify/functions/wearable-prefetch", { method: "POST" }))],
  ["oura", "status", () => status("oura", "athlete-token")],
  ["oura", "a sync", () => sync("oura", "athlete-token")],
  ["oura", "oura-sync", () => ouraSync(new Request(origin + "/.netlify/functions/oura-sync", {
    method: "POST", headers: { authorization: "Bearer sync-secret" }, body: JSON.stringify({ user_id: "athlete-1" }),
  }))],
])("a %s disconnect during %s's token refresh", (provider, _path, run) => {
  it("stays disconnected when the provider answers the refresh after it", async () => {
    vi.stubEnv("OURA_SYNC_SECRET", "sync-secret");
    const seen = deferred();
    const gate = deferred();
    useBackend({
      sessions: { "athlete-token": "athlete-1" }, singleUseRefresh: true,
      onRefresh: () => { seen.resolve(); return gate.promise; },
    });
    expect((await connectInApp(provider, "athlete-token", "first")).status).toBe(200);
    expire("athlete-1", provider);

    const running = run();
    await seen.promise;
    const disconnected = await handlers[provider](new Request(`${origin}/api/${provider}/disconnect`, {
      method: "POST", headers: { authorization: "Bearer athlete-token" },
    }));
    expect(disconnected.status).toBe(200);
    expect(backend.account("athlete-1", provider)).toBeNull();
    gate.resolve();
    await running;

    expect(backend.account("athlete-1", provider)).toBeNull();
    expect(backend.linked).toHaveLength(1);
    expect(await (await status(provider, "athlete-token")).json()).toMatchObject({ connected: false });
  });
});

it("still refuses a Strava account linked elsewhere without touching the holder's tokens", async () => {
  useBackend({ sessions: { "athlete-token": "athlete-1", "other-token": "other-1" }, accounts: { first: "one-account", second: "one-account" }, refreshStatus: { first: 401 } });
  expect((await connectInApp("strava", "athlete-token", "first")).status).toBe(200);
  const app = await connectInApp("strava", "other-token", "second");
  expect(await app.json()).toEqual({ error: "state_token_mismatch" });
  expect(backend.refreshes).toEqual([]);
  expect(backend.account("athlete-1", "strava")).toMatchObject({ provider_user_id: "one-account" });
});
