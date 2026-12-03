import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../functions/log-event";

const marker = { name: "first_workout_choice_shown", at: "2026-11-29T21:19:40.000Z" };
function request(body) {
  return new Request("http://local.test/api/log-event", { method: "POST",
    headers: { authorization: "Bearer synthetic", "content-type": "application/json" }, body: JSON.stringify(body) });
}
describe("first workout event acknowledgements", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "http://local.test");
    vi.stubEnv("SUPABASE_ANON_KEY", "synthetic-anon");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-role");
    // Identity, then the admitted-profile check.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ id: "owner" })).mockResolvedValueOnce(Response.json([{ id: "owner" }])));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it("stores only the signed-in identity, step and original time", async () => {
    fetch.mockResolvedValueOnce(new Response(null)).mockResolvedValueOnce(new Response(null, { status: 201 }));
    const response = await handler(request({ ...marker, user_id: "other", weight: 123 }));
    expect(await response.json()).toEqual({ recorded: true });
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ user_id: "owner", name: marker.name, client_at: marker.at });
  });
  it("retains the client-side retry when the events table is unavailable", async () => {
    fetch.mockResolvedValueOnce(new Response(null)).mockResolvedValueOnce(new Response(null, { status: 404 }));
    const response = await handler(request(marker));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ recorded: false });
  });
  it("rejects a malformed workout timestamp before writing it", async () => {
    expect((await handler(request({ ...marker, at: "today" }))).status).toBe(400);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
