// Replacing the recovery phrase: only for the signed-in athlete, and only with
// the current password. An unlocked phone alone must not be enough.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../functions/recovery-phrase";
import { deriveRecoveryHash } from "../../src/recoveryKdf";

const recovery = { hash: "ab".repeat(32), salt: "cd".repeat(16), kdf: "pbkdf2-sha256-600k" };
const send = (body = {}, authorization = "Bearer session-a") =>
  handler(new Request("https://example.test/api/recovery-phrase", {
    method: "POST", headers: { authorization },
    body: JSON.stringify({ expectedOwner: "athlete-a", password: "password1", recovery, ...body }),
  }));
const answer = (value, status = 200) => Response.json(value, { status });
let upstream, identity, password, update, logout;
function route(input) {
  const url = new URL(String(input));
  if (url.pathname === "/auth/v1/user") return identity();
  if (url.pathname === "/auth/v1/token") return password();
  if (url.pathname === "/auth/v1/logout") return logout();
  if (url.pathname === "/rest/v1/profiles") return update();
  throw new Error("Unexpected request: " + url.pathname);
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://database.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "public-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "server-only");
  identity = () => answer({ id: "athlete-a", email: "a@internal" });
  password = () => answer({ access_token: "from-the-check", user: { id: "athlete-a" } });
  update = () => answer([{ id: "athlete-a" }]);
  logout = () => new Response(null, { status: 204 });
  upstream = vi.fn(async (input, init) => route(input, init));
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const calls = path => upstream.mock.calls.filter(([input]) => new URL(String(input)).pathname === path);

describe("replacing the recovery phrase", () => {
  it("checks the session and the current password, then writes only that athlete's row", async () => {
    const result = await send();
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ updated: true });
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(calls("/auth/v1/user")[0][1].headers.authorization).toBe("Bearer session-a");
    expect(JSON.parse(calls("/auth/v1/token")[0][1].body)).toEqual({ email: "a@internal", password: "password1" });
    const [[address, init]] = calls("/rest/v1/profiles");
    expect(new URL(address).searchParams.get("id")).toBe("eq.athlete-a");
    expect(init.method).toBe("PATCH");
    expect(init.headers.authorization).toBe("Bearer server-only");
    expect(JSON.parse(init.body)).toEqual({ recovery_hash: recovery.hash, recovery_salt: recovery.salt, recovery_kdf: recovery.kdf });
  });

  it("ends the session the password check opened, and not the athlete's own", async () => {
    await send();
    const [[address, init]] = calls("/auth/v1/logout");
    expect(new URL(address).searchParams.get("scope")).toBe("local");
    expect(init.headers.authorization).toBe("Bearer from-the-check");
  });

  it.each([
    ["no session", {}, {}, "", 401],
    ["a session that ended", { identity: () => answer({}, 401) }, {}, "Bearer session-a", 401],
    ["another account signed in meanwhile", { identity: () => answer({ id: "athlete-b", email: "b@internal" }) }, {}, "Bearer session-b", 409],
    ["no password", {}, { password: "" }, "Bearer session-a", 400],
    ["a wrong password", { password: () => answer({}, 400) }, {}, "Bearer session-a", 403],
    ["too many attempts", { password: () => answer({}, 429) }, {}, "Bearer session-a", 429],
    ["a password of someone else", { password: () => answer({ user: { id: "athlete-b" } }) }, {}, "Bearer session-a", 403],
    ["Supabase being down", { password: () => answer({}, 503) }, {}, "Bearer session-a", 503],
  ])("changes nothing with %s", async (_name, replies, body, token, status) => {
    if (replies.identity) identity = replies.identity;
    if (replies.password) password = replies.password;
    expect((await send(body, token)).status).toBe(status);
    expect(calls("/rest/v1/profiles")).toEqual([]);
  });

  it.each([
    ["nothing", undefined],
    ["the phrase itself", "correct horse battery staple"],
    ["a hash of another shape", { ...recovery, hash: "short" }],
    ["the old single-round version", { ...recovery, kdf: "sha256" }],
  ])("refuses %s in place of a derived hash, before asking Supabase anything", async (_name, value) => {
    expect((await send({ recovery: value })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("takes what the browser derives", async () => {
    expect((await send({ recovery: await deriveRecoveryHash("a phrase worth keeping") })).status).toBe(200);
  });

  it("doesn't report success unless the row changed", async () => {
    update = () => answer([]);
    expect((await send()).status).toBe(503);
    update = () => answer({ message: "no" }, 500);
    expect((await send()).status).toBe(503);
  });
});
