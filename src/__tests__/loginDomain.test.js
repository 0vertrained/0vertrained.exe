// A login is username@<domain>. While logins move from the first domain to
// another, signing in finds an account at either.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_DOMAIN, OUR_DOMAIN, loginAddress, loginAddresses } from "../loginDomain";

const db = vi.hoisted(() => ({ signIn: vi.fn(), addresses: [] }));
vi.mock("../supabaseClient", () => ({
  supabase: { auth: { signInWithPassword: db.signIn } },
  usernameToInternalId: name => name + "@new.test",
  internalIdsFor: name => db.addresses.map(domain => `${name}@${domain}`),
}));
import { logIn } from "../auth";

const wrong = { data: { user: null }, error: { status: 400, message: "Invalid login credentials" } };
beforeEach(() => { db.signIn.mockReset(); db.addresses = ["new.test", FIRST_DOMAIN]; });
const asked = () => db.signIn.mock.calls.map(([{ email }]) => email);

describe("login addresses", () => {
  it("looks at both domains, and first at the one new logins are made at", () => {
    const [first, ...rest] = loginAddresses("Runner ");
    expect(first).toBe(loginAddress("runner"));
    expect([first, ...rest].sort()).toEqual([`runner@${FIRST_DOMAIN}`, `runner@${OUR_DOMAIN}`]);
  });

  it("puts a domain from the environment before both", () => {
    expect(loginAddresses("runner", " Logins.Example.test "))
      .toEqual(["runner@logins.example.test", `runner@${OUR_DOMAIN}`, `runner@${FIRST_DOMAIN}`]);
    expect(loginAddress("runner", "logins.example.test")).toBe("runner@logins.example.test");
  });
});

describe("signing in while logins move", () => {
  it("asks the new address, and stops there once it works", async () => {
    db.signIn.mockResolvedValue({ data: { user: { id: "a" } }, error: null });
    expect(await logIn({ username: "Runner", password: "password1" })).toEqual({ user: { id: "a" } });
    expect(asked()).toEqual(["runner@new.test"]);
  });

  it("finds an account that hasn't moved", async () => {
    db.signIn.mockResolvedValueOnce(wrong).mockResolvedValueOnce({ data: { user: { id: "a" } }, error: null });
    expect(await logIn({ username: "runner", password: "password1" })).toEqual({ user: { id: "a" } });
    expect(asked()).toEqual(["runner@new.test", "runner@" + FIRST_DOMAIN]);
  });

  it("says the same as ever when neither has it", async () => {
    db.signIn.mockResolvedValue(wrong);
    expect(await logIn({ username: "runner", password: "nope" })).toEqual({ error: "Invalid username or password." });
    expect(asked()).toHaveLength(2);
  });

  it.each([[429], [500], [0]])("doesn't ask again after an answer of %d", async (status) => {
    db.signIn.mockResolvedValue({ data: { user: null }, error: { status } });
    expect((await logIn({ username: "runner", password: "password1" })).error).toBeTruthy();
    expect(asked()).toHaveLength(1);
  });
});
