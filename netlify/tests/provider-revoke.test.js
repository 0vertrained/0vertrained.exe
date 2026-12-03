// Disconnecting a provider withdraws this app's access at the provider too.
// Revocation is best effort: it never blocks or fails the local deletion.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import whoop from "../functions/whoop-auth.js";
import oura from "../functions/oura-auth.js";
import strava from "../functions/strava-auth.js";
import { encryptSecret } from "../functions/_provider-standard.js";
import { revokeAtProvider, revokeProviderGrants } from "../functions/_provider-revoke.js";

const origin = "https://0vertrained.netlify.app";
const hourAhead = () => new Date(Date.now() + 3_600_000).toISOString();
const stored = (provider, token, expires_at = hourAhead()) => ({
  user_id: "athlete-1", provider, status: "connected", expires_at, provider_user_id: "7", scopes_granted: [],
  access_token_ciphertext: encryptSecret(token), refresh_token_ciphertext: encryptSecret("refresh-" + token),
});

let log, accounts, providerReply;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://db.example.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "revoke-test-encryption-key");
  vi.stubEnv("STRAVA_CLIENT_ID", "s");
  vi.stubEnv("STRAVA_CLIENT_SECRET", "ss");
  vi.stubEnv("STRAVA_REDIRECT_URI", origin + "/api/strava/callback");
  log = [];
  accounts = [];
  providerReply = () => new Response(null, { status: 204 });
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || "GET").toUpperCase();
    log.push({ method, host: url.host, path: url.pathname, url, init });
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "athlete-1" });
    if (url.host !== "db.example.test") return providerReply(url, init);
    if (url.pathname === "/rest/v1/connected_accounts" && method === "GET") {
      const provider = url.searchParams.get("provider")?.replace(/^eq\./, "");
      return Response.json(accounts.filter(account => !provider || account.provider === provider));
    }
    return Response.json([]);
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const disconnect = (handler, provider) => handler(new Request(`${origin}/api/${provider}/disconnect`, {
  method: "POST", headers: { authorization: "Bearer session" },
}));
const providerCalls = () => log.filter(call => call.host !== "db.example.test");
const firstLocalDelete = () => log.findIndex(call => call.host === "db.example.test" && call.method === "DELETE");

describe.each([
  ["whoop", whoop, "api.prod.whoop.com", "/developer/v2/user/access", "DELETE"],
  ["oura", oura, "api.ouraring.com", "/oauth/revoke", "POST"],
  ["strava", strava, "www.strava.com", "/oauth/deauthorize", "POST"],
])("%s disconnect", (provider, handler, host, path, method) => {
  it("revokes the grant at the provider before deleting local data", async () => {
    accounts = [stored(provider, provider + "-token")];
    const response = await disconnect(handler, provider);
    expect(response.status).toBe(200);
    const [revoke] = providerCalls();
    expect(revoke).toMatchObject({ host, path, method });
    const sent = revoke.init.headers?.authorization || revoke.url.searchParams.get("access_token") || new URLSearchParams(revoke.init.body).get("access_token");
    expect(sent).toMatch(new RegExp(provider + "-token$"));
    expect(log.indexOf(revoke)).toBeLessThan(firstLocalDelete());
  });

  it("still disconnects when the provider refuses or can't be reached", async () => {
    accounts = [stored(provider, provider + "-token")];
    providerReply = () => Promise.reject(new Error("offline"));
    expect((await disconnect(handler, provider)).status).toBe(200);
    providerReply = () => new Response(null, { status: 500 });
    expect((await disconnect(handler, provider)).status).toBe(200);
    expect(firstLocalDelete()).toBeGreaterThan(-1);
  });
});

it("refreshes an expired Strava token without recreating the connection, then deauthorizes", async () => {
  accounts = [stored("strava", "old-token", new Date(Date.now() - 60_000).toISOString())];
  providerReply = url => url.pathname === "/oauth/token"
    ? Response.json({ access_token: "fresh-token", refresh_token: "fresh-refresh", expires_at: Math.floor(Date.now() / 1000) + 21_600 })
    : new Response(null, { status: 200 });
  expect((await disconnect(strava, "strava")).status).toBe(200);
  const deauthorize = providerCalls().find(call => call.path === "/oauth/deauthorize");
  expect(new URLSearchParams(deauthorize.init.body).get("access_token")).toBe("fresh-token");
  const writes = log.filter(call => call.path === "/rest/v1/connected_accounts" && ["POST", "PATCH"].includes(call.method));
  expect(writes.map(call => call.method)).toEqual(["PATCH"]);
});

describe("revocation time limit", () => {
  it("gives up on a provider that never answers", async () => {
    fetch.mockImplementation(() => new Promise(() => {}));
    const started = Date.now();
    expect(await revokeAtProvider("whoop", "token", { timeoutMs: 20 })).toEqual({ ok: false, reason: "unreachable" });
    expect(await revokeProviderGrants("https://db.example.test", "service", "athlete-1", { timeoutMs: 20 })).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("skips unknown providers and missing tokens without a request", async () => {
    expect(await revokeAtProvider("manual", "token")).toEqual({ ok: false, reason: "skipped" });
    expect(await revokeAtProvider("oura", "")).toEqual({ ok: false, reason: "skipped" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
