import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../functions/account-delete";
const send = (body = { expectedOwner: "athlete-a", password: "password1" }, authorization = "Bearer session-a") =>
  handler(new Request("https://example.test/api/account-delete", { method: "POST", headers: { authorization }, body: JSON.stringify(body) }));
const answer = (value, status = 200) => Response.json(value, { status });
let upstream;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://database.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "public-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "server-only");
  upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("delete an authenticated account", () => {
  it("requires a session, matching identity and current password, then deletes only that identity", async () => {
    upstream.mockResolvedValueOnce(answer({ id: "athlete-a", email: "a@internal" }))
      .mockResolvedValueOnce(answer({ user: { id: "athlete-a" } })).mockResolvedValueOnce(answer({}));
    const result = await send();
    expect(await result.json()).toEqual({ deleted: true });
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(upstream.mock.calls[0][1].headers.authorization).toBe("Bearer session-a");
    expect(JSON.parse(upstream.mock.calls[1][1].body)).toEqual({ email: "a@internal", password: "password1" });
    expect(upstream.mock.calls[2][0]).toBe("https://database.test/auth/v1/admin/users/athlete-a");
    expect(upstream.mock.calls[2][1].method).toBe("DELETE");
  });
  it.each([
    [[], "", 401],
    [[answer({ id: "athlete-b", email: "b@internal" })], "Bearer session-b", 409],
    [[answer({ id: "athlete-a", email: "a@internal" }), answer({}, 400)], "Bearer session-a", 403],
    [[answer({ id: "athlete-a", email: "a@internal" }), answer({}, 429)], "Bearer session-a", 429],
    [[answer({ id: "athlete-a", email: "a@internal" }), answer({ user: { id: "athlete-b" } })], "Bearer session-a", 403],
  ])("does not delete on failed verification", async (replies, token, status) => {
    for (const reply of replies) upstream.mockResolvedValueOnce(reply);
    expect((await send(undefined, token)).status).toBe(status);
    expect(upstream.mock.calls.some(([, init]) => init.method === "DELETE")).toBe(false);
  });
  it("requires a confirmed database deletion before returning success", async () => {
    upstream.mockResolvedValueOnce(answer({ id: "athlete-a", email: "a@internal" }))
      .mockResolvedValueOnce(answer({ user: { id: "athlete-a" } })).mockResolvedValueOnce(answer({}, 500));
    expect((await send()).status).toBe(503);
  });
});
