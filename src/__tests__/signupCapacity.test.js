import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ state: vi.fn(), rpc: vi.fn(), register: vi.fn() }));
vi.mock("../supabaseClient", () => ({ supabase: {
  from: () => ({ select: () => ({ eq: () => ({ single: db.state }) }) }),
  rpc: db.rpc, auth: { signUp: db.register },
} }));
import { NEW_ACCOUNTS_PAUSED, getSignupStatus, signUp } from "../auth";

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
  it.each([
    ["full", { data: { max_users: 5 } }],
    ["paused", { data: { max_users: 5, signup_locked: true } }],
  ])("a %s sign-up says new accounts are paused, without counts or anyone to ask", async (_, state) => {
    db.state.mockResolvedValue(state);
    db.rpc.mockResolvedValue({ data: 5 });
    const { error } = await signUp({ username: "runner", password: "local-test9", recoveryPhrase: "local phrase" });
    expect(error).toBe(NEW_ACCOUNTS_PAUSED);
    expect(error).not.toMatch(/\d|admin|beta|limit/i);
    expect(db.register).not.toHaveBeenCalled();
  });
});
