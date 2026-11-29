import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "../supabaseClient";
import { clearWorkoutFunnel, flushWorkoutFunnel, markWorkoutFunnel } from "../workoutFunnel";

vi.mock("../supabaseClient", () => ({ supabase: { auth: { getSession: vi.fn() } } }));
const loggedIn = owner => supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: owner }, access_token: "synthetic" } } });

describe("durable, account-scoped activation markers", () => {
  beforeEach(() => { localStorage.clear(); loggedIn("a"); vi.stubGlobal("fetch", vi.fn()); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("delivers the original marker after an offline reopen, once an authenticated insert is confirmed", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await markWorkoutFunnel("a", "started");
    expect(fetch).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    fetch.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({ recorded: true }));
    await flushWorkoutFunnel("a");
    await Promise.all([flushWorkoutFunnel("a"), markWorkoutFunnel("a", "started")]);
    await flushWorkoutFunnel("a");
    expect(fetch).toHaveBeenCalledTimes(2);
    const [first, second] = fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(Object.keys(first).sort()).toEqual(["at", "name"]);
    expect(first).toEqual({ name: "first_workout_logger_started", at: expect.any(String) });
    expect(second).toEqual(first);
  });
  it("does not send another athlete's markers, samples or unrecognized steps; deletion clears pending work", async () => {
    await markWorkoutFunnel("b", "shown");
    await markWorkoutFunnel("a", "unexpected");
    await markWorkoutFunnel("demo", "started");
    expect(fetch).not.toHaveBeenCalled();
    clearWorkoutFunnel("b");
    loggedIn("b");
    await flushWorkoutFunnel("b");
    expect(fetch).not.toHaveBeenCalled();
  });
});
