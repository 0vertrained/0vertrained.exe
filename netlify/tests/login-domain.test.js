// Moving logins off a domain somebody else owns: nothing until the domain is
// changed, then every login that hasn't moved, and only its address.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import moveLogins from "../functions/login-domain.js";

let accounts, taken;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://database.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "server-only");
  vi.stubEnv("VITE_AUTH_EMAIL_DOMAIN", "logins.example.test");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  taken = new Set();
  accounts = Array.from({ length: 5 }, (_, n) => ({ id: "id-" + n, email: `athlete${n}@athlete.app`, password: "kept" }));
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    expect(init.headers.authorization).toBe("Bearer server-only");
    if (init.method === "PUT") {
      const change = JSON.parse(init.body);
      expect(Object.keys(change).sort()).toEqual(["email", "email_confirm"]);
      if (taken.has(change.email)) return Response.json({ code: "email_exists" }, { status: 422 });
      const account = accounts.find(({ id }) => id === url.pathname.split("/").pop());
      Object.assign(account, { email: change.email });
      return Response.json(account);
    }
    const page = Number(url.searchParams.get("page")), size = Number(url.searchParams.get("per_page"));
    return Response.json({ users: accounts.slice((page - 1) * size, page * size) });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
const run = async () => (await moveLogins()).json();

describe("moving logins to another domain", () => {
  it("does nothing, and asks nothing, while the domain is the first one", async () => {
    vi.stubEnv("VITE_AUTH_EMAIL_DOMAIN", "athlete.app");
    expect(await run()).toEqual({ moved: 0, left: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("moves every login that is still at the first domain, across pages, and is done after that", async () => {
    accounts = Array.from({ length: 450 }, (_, n) => ({ id: "id-" + n, email: `Athlete${n}@athlete.app`, password: "kept" }));
    accounts.push({ id: "other", email: "someone@elsewhere.test" });
    expect(await run()).toEqual({ moved: 450, left: 0 });
    expect(accounts[0]).toEqual({ id: "id-0", email: "athlete0@logins.example.test", password: "kept" });
    expect(accounts.at(-1).email).toBe("someone@elsewhere.test");
    expect(accounts.filter(({ email }) => email.endsWith("@athlete.app"))).toEqual([]);
    expect(await run()).toEqual({ moved: 0, left: 0 });
  });

  it("moves them to our own domain when the environment names none", async () => {
    vi.stubEnv("VITE_AUTH_EMAIL_DOMAIN", "");
    expect(await run()).toEqual({ moved: 5, left: 0 });
    expect(accounts[0].email).toBe("athlete0@users.0vertrained.com");
  });

  it("leaves a login whose new address is taken, and moves the others", async () => {
    taken.add("athlete2@logins.example.test");
    expect(await run()).toEqual({ moved: 4, left: 1 });
    expect(accounts[2].email).toBe("athlete2@athlete.app");
  });

  it("stops before Netlify would stop it, and goes on at the next run", async () => {
    vi.useFakeTimers();
    const database = globalThis.fetch;
    vi.stubGlobal("fetch", async (input, init) => { vi.advanceTimersByTime(8_000); return database(input, init); });
    expect(await run()).toEqual({ moved: 2, left: 3 });
    expect(await run()).toEqual({ moved: 2, left: 1 });
    expect(await run()).toEqual({ moved: 1, left: 0 });
  });

  it("changes nothing when the accounts can't be listed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
    expect((await moveLogins()).status).toBe(502);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
