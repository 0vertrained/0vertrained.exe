import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ state: vi.fn(), rpc: vi.fn(), register: vi.fn() }));
vi.mock("../supabaseClient", () => ({ supabase: {
  from: () => ({ select: () => ({ eq: () => ({ single: db.state }) }) }),
  rpc: db.rpc, auth: { signUp: db.register },
} }));
import { getSignupStatus, signUp } from "../auth";

beforeEach(() => { vi.clearAllMocks(); });
describe("signup availability", () => {
  it.each([
    [{ error: { message: "offline" } }, null],
    [{ data: { max_users: 5 } }, { error: { message: "offline" } }],
    [{ data: { max_users: 5 } }, { data: null }],
  ])("keeps an unreadable capacity separate from a confirmed full beta", async (state, count) => {
    db.state.mockResolvedValue(state);
    db.rpc.mockResolvedValue(count);
    expect((await getSignupStatus()).open).toBeNull();
    expect((await signUp({ username: "runner", password: "local-test9", recoveryPhrase: "local phrase" })).capacityUnavailable).toBe(true);
    expect(db.register).not.toHaveBeenCalled();
  });
  it("distinguishes available, full and paused", async () => {
    db.state.mockResolvedValue({ data: { max_users: 5 } });
    db.rpc.mockResolvedValueOnce({ data: 4 }).mockResolvedValueOnce({ data: 5 });
    expect((await getSignupStatus()).open).toBe(true);
    expect((await getSignupStatus()).open).toBe(false);
    db.state.mockResolvedValue({ data: { max_users: 5, signup_locked: true } });
    expect(await getSignupStatus()).toMatchObject({ open: false, locked: true });
  });
});
