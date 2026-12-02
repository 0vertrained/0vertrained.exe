import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const owner = "athlete-a";
vi.mock("../supabaseClient", () => ({ supabase: { auth: {
  getSession: async () => ({ data: { session: { user: { id: "athlete-a" }, access_token: "session" } } }),
} } }));
vi.mock("../native", () => ({ nativePlugin: () => null }));
vi.mock("../appApi", () => ({ appApiFetch: vi.fn() }));

let appApiFetch, useProSubscription, OWNED_ELSEWHERE, entitlementCache;
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("VITE_PRO_BILLING_ENABLED", "true");
  localStorage.clear();
  ({ appApiFetch } = await import("../appApi"));
  ({ useProSubscription } = await import("../billing/useProSubscription"));
  ({ OWNED_ELSEWHERE, entitlementCache } = await import("../billing/subscription"));
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

const answer = (status, body) => Promise.resolve(Response.json(body, { status }));
const expiry = () => new Date(Date.now() + 3_600_000).toISOString();

describe("web Pro access", () => {
  it("unlocks a subscriber from the device's last verified entitlement while the server is still answering", async () => {
    const until = expiry();
    entitlementCache.write(owner, until);
    let reply;
    appApiFetch.mockReturnValue(new Promise(resolve => { reply = resolve; }));
    const { result } = renderHook(() => useProSubscription(owner, true, false));
    expect(result.current).toMatchObject({ required: true, allowed: true, ready: false, activeUntil: until });
    await act(async () => { reply(Response.json({ owner, activeUntil: null })); });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.allowed).toBe(false);
  });

  it("reports an unknown state, not a locked one, before the first answer when nothing is saved", async () => {
    appApiFetch.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useProSubscription(owner, true, false));
    // Checking from the first render, before the check itself has started.
    expect(result.current).toMatchObject({ required: true, allowed: false, ready: false, checking: true });
  });

  it("stops checking when the check fails, and says why", async () => {
    appApiFetch.mockImplementation(() => answer(503, { error: "Couldn’t verify your subscription. Check your connection." }));
    const { result } = renderHook(() => useProSubscription(owner, true, false));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(result.current).toMatchObject({ allowed: false, ready: false, message: "Couldn’t verify your subscription. Check your connection." });
  });

  it.each([
    ["a refused purchase", () => answer(403, { error: "Refused", ownedByAnotherAccount: true })],
    ["a moved subscription", () => answer(200, { owner, activeUntil: null, productId: null, ownedByAnotherAccount: true })],
  ])("explains %s that belongs to another 0VERTRAINED account", async (_case, reply) => {
    appApiFetch.mockImplementation(reply);
    const { result } = renderHook(() => useProSubscription(owner, true, false));
    await waitFor(() => expect(result.current.message).toBe(OWNED_ELSEWHERE));
    expect(OWNED_ELSEWHERE).toBe("This App Store subscription belongs to another 0VERTRAINED account.");
  });
});
