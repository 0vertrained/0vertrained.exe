// The browser half of replacing a recovery phrase: it sends the derived hash
// and the current password to the server, never the phrase, and never writes
// the profile itself.
import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ session: null, from: vi.fn(), request: vi.fn() }));
vi.mock("../supabaseClient", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: db.session } }) }, from: db.from },
  usernameToInternalId: name => name + "@internal",
}));
vi.mock("../appApi", () => ({ appApiFetch: db.request }));
vi.mock("../recoveryKdf", () => ({ deriveRecoveryHash: async () => ({ hash: "derived", salt: "salted", kdf: "current" }) }));
import { changeRecoveryPhrase } from "../auth";

beforeEach(() => {
  db.session = { access_token: "session-a", user: { id: "athlete-a" } };
  db.from.mockReset();
  db.request.mockReset();
  db.request.mockResolvedValue(Response.json({ updated: true }));
});

it("sends the hash and the current password, and not the phrase", async () => {
  expect(await changeRecoveryPhrase({ newPhrase: "a phrase worth keeping", password: "password1" })).toEqual({ ok: true });
  const [path, init] = db.request.mock.calls[0];
  expect(path).toBe("/api/recovery-phrase");
  expect(init.headers.authorization).toBe("Bearer session-a");
  expect(JSON.parse(init.body)).toEqual({ expectedOwner: "athlete-a", password: "password1", recovery: { hash: "derived", salt: "salted", kdf: "current" } });
  expect(init.body).not.toContain("worth keeping");
  expect(db.from).not.toHaveBeenCalled();
});

it("asks for the password and a session before sending anything", async () => {
  expect((await changeRecoveryPhrase({ newPhrase: "a phrase worth keeping" })).error).toBe("Enter your current password.");
  db.session = null;
  expect((await changeRecoveryPhrase({ newPhrase: "a phrase worth keeping", password: "password1" })).error).toMatch(/signed in/);
  expect(db.request).not.toHaveBeenCalled();
});

it("shows what the server said, and copes with no answer", async () => {
  db.request.mockResolvedValue(Response.json({ error: "The current password did not match." }, { status: 403 }));
  expect(await changeRecoveryPhrase({ newPhrase: "a phrase worth keeping", password: "wrong" })).toEqual({ error: "The current password did not match." });
  db.request.mockRejectedValue(new Error("offline"));
  expect((await changeRecoveryPhrase({ newPhrase: "a phrase worth keeping", password: "password1" })).error).toMatch(/Check your connection/);
});
