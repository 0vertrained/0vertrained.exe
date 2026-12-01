import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../functions/account-delete";
import { encryptSecret } from "../functions/_provider-standard.js";
const send = (body = { expectedOwner: "athlete-a", password: "password1" }, authorization = "Bearer session-a") =>
  handler(new Request("https://example.test/api/account-delete", { method: "POST", headers: { authorization }, body: JSON.stringify(body) }));
const answer = (value, status = 200) => Response.json(value, { status });
let upstream, identity, password, removal, accounts, providers;
// Routes by address so provider revocation can run alongside the identity checks.
function route(input, init = {}) {
  const url = new URL(String(input));
  if (url.pathname === "/auth/v1/user") return identity();
  if (url.pathname === "/auth/v1/token") return password();
  if (url.pathname.startsWith("/auth/v1/admin/users/")) return removal();
  if (url.pathname === "/rest/v1/connected_accounts") return accounts();
  return providers(url, init);
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://database.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "public-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "server-only");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "account-delete-test-key");
  identity = () => answer({ id: "athlete-a", email: "a@internal" });
  password = () => answer({ user: { id: "athlete-a" } });
  removal = () => answer({});
  accounts = () => answer([]);
  providers = () => answer({});
  upstream = vi.fn(async (input, init) => route(input, init));
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const calls = path => upstream.mock.calls.filter(([input]) => String(input).includes(path));
describe("delete an authenticated account", () => {
  it("requires a session, matching identity and current password, then deletes only that identity", async () => {
    const result = await send();
    expect(await result.json()).toEqual({ deleted: true });
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(calls("/auth/v1/user")[0][1].headers.authorization).toBe("Bearer session-a");
    expect(JSON.parse(calls("/auth/v1/token")[0][1].body)).toEqual({ email: "a@internal", password: "password1" });
    const [[address, init]] = calls("/auth/v1/admin/users/");
    expect(address).toBe("https://database.test/auth/v1/admin/users/athlete-a");
    expect(init.method).toBe("DELETE");
  });
  it.each([
    [{}, "", 401],
    [{ identity: () => answer({ id: "athlete-b", email: "b@internal" }) }, "Bearer session-b", 409],
    [{ password: () => answer({}, 400) }, "Bearer session-a", 403],
    [{ password: () => answer({}, 429) }, "Bearer session-a", 429],
    [{ password: () => answer({ user: { id: "athlete-b" } }) }, "Bearer session-a", 403],
  ])("does not delete on failed verification", async (replies, token, status) => {
    if (replies.identity) identity = replies.identity;
    if (replies.password) password = replies.password;
    expect((await send(undefined, token)).status).toBe(status);
    expect(upstream.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    expect(calls("/rest/v1/connected_accounts")).toEqual([]);
  });
  it("requires a confirmed database deletion before returning success", async () => {
    removal = () => answer({}, 500);
    expect((await send()).status).toBe(503);
  });
});

describe("provider access on account deletion", () => {
  const hourAhead = () => new Date(Date.now() + 3_600_000).toISOString();
  const stored = (provider, token, expires_at = hourAhead()) => ({
    user_id: "athlete-a", provider, status: "connected", expires_at,
    access_token_ciphertext: encryptSecret(token), refresh_token_ciphertext: encryptSecret("refresh-" + token),
  });

  it("revokes each connected provider's grant before deleting the identity", async () => {
    accounts = () => answer([stored("strava", "strava-token"), stored("oura", "oura-token"), stored("whoop", "whoop-token")]);
    const order = [];
    providers = url => { order.push(url.host); return answer({}); };
    removal = () => { order.push("delete"); return answer({}); };
    expect((await send()).status).toBe(200);
    expect(new URL(calls("/rest/v1/connected_accounts")[0][0]).searchParams.get("user_id")).toBe("eq.athlete-a");
    const strava = calls("www.strava.com/oauth/deauthorize")[0][1];
    expect(strava.method).toBe("POST");
    expect(new URLSearchParams(strava.body).get("access_token")).toBe("strava-token");
    const oura = calls("api.ouraring.com/oauth/revoke")[0];
    expect(new URL(oura[0]).searchParams.get("access_token")).toBe("oura-token");
    expect(oura[1].method).toBe("POST");
    const whoop = calls("api.prod.whoop.com/developer/v2/user/access")[0][1];
    expect(whoop).toMatchObject({ method: "DELETE", headers: { authorization: "Bearer whoop-token" } });
    expect(order.at(-1)).toBe("delete");
    expect(order).toHaveLength(4);
  });

  it("still deletes the account when providers refuse, fail or can't be read", async () => {
    accounts = () => answer([stored("oura", "oura-token"), stored("whoop", "whoop-token")]);
    providers = url => url.host === "api.ouraring.com" ? answer({}, 401) : Promise.reject(new Error("offline"));
    expect((await send()).status).toBe(200);
    accounts = () => Promise.reject(new Error("offline"));
    expect((await send()).status).toBe(200);
    expect(calls("/auth/v1/admin/users/")).toHaveLength(2);
  });

  it("skips an expired WHOOP or Oura token rather than refreshing a connection being removed", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    accounts = () => answer([stored("oura", "old-oura", past), stored("whoop", "old-whoop", past)]);
    expect((await send()).status).toBe(200);
    expect(calls("api.ouraring.com")).toEqual([]);
    expect(calls("api.prod.whoop.com")).toEqual([]);
  });
});
