import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const getSession = vi.hoisted(() => vi.fn());
vi.mock("../supabaseClient", () => ({ supabase: { auth: { getSession } } }));
import { requestDeletion } from "../accountDeletion";

let request;
beforeEach(() => {
  getSession.mockReset();
  request = vi.fn();
  vi.stubGlobal("fetch", request);
});
afterEach(() => vi.unstubAllGlobals());
describe("deletion client", () => {
  it.each([
    ["b", true],
    ["a", false],
  ])("rejects a changed owner or replaced session before submitting credentials", async (id, current) => {
    getSession.mockResolvedValue({ data: { session: { user: { id }, access_token: "fixture-token" } } });
    await expect(requestDeletion("a", "fixture-password", () => current)).rejects.toThrow(/sign-in changed/);
    expect(request).not.toHaveBeenCalled();
  });
  it("requires a deletion receipt even on a web fallback returning 200", async () => {
    getSession.mockResolvedValue({ data: { session: { user: { id: "a" }, access_token: "fixture-token" } } });
    request.mockResolvedValue(new Response("<html>Offline</html>"));
    await expect(requestDeletion("a", "fixture-password", () => true)).rejects.toThrow(/confirm deletion/);
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("/api/account-delete");
    expect(JSON.parse(options.body).expectedOwner).toBe("a");
    expect(options.headers.authorization).toBe("Bearer fixture-token");
  });
});
