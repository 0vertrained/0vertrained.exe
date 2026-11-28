import { afterEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ signup: vi.fn(), insert: vi.fn(), profileRead: vi.fn() }));
vi.mock("../recoveryKdf", () => ({ deriveRecoveryHash: async () => ({ hash: "derived", salt: "salt", kdf: "v2" }) }));
vi.mock("../supabaseClient", () => ({ usernameToInternalId: name => name + "@test", supabase: {
  from: table => table === "app_state" ? { select: () => ({ eq: () => ({ single: async () => ({ data: { max_users: 5 } }) }) }) } : {
    insert: db.insert, select: () => ({ eq: () => ({ limit: db.profileRead }) }),
  },
  rpc: async () => ({ data: 1 }),
  auth: { signUp: db.signup, getUser: async () => ({ data: { user: { id: "athlete", email: "runner@test" } } }) },
} }));
import { ensureProfileExists, signUp } from "../auth";
afterEach(() => vi.clearAllMocks());
it("lets signup save the recovery phrase before the concurrently signed-in boot repairs an orphan", async () => {
  let insertDone;
  db.insert.mockImplementation(() => new Promise(resolve => { insertDone = resolve; }));
  let boot;
  db.signup.mockImplementation(async () => {
    boot = ensureProfileExists();
    return { data: { user: { id: "athlete" } } };
  });
  db.profileRead.mockResolvedValue({ data: [{ id: "athlete" }] });
  const registration = signUp({ username: "runner", password: "password9", recoveryPhrase: "sample phrase" });
  await vi.waitFor(() => expect(insertDone).toBeTypeOf("function"));
  expect(db.profileRead).not.toHaveBeenCalled();
  insertDone({});
  expect(await registration).toEqual({ user: { id: "athlete" } });
  expect(await boot).toEqual({ ok: true, existed: true });
  expect(db.insert).toHaveBeenCalledTimes(1);
  expect(db.insert.mock.calls[0][0].recovery_hash).toBe("derived");
});
