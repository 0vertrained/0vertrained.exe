// One account can't fill the list of devices, and the scheduled jobs read all
// of it: Supabase answers at most 1,000 rows at a time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import webpush from "web-push";
import subscribe from "../functions/push-subscribe.js";
import reminders from "../functions/push-reminders.js";
import courier from "../functions/edition-courier.js";
import { MAX_DEVICES } from "../functions/_push-list.js";

vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

// A small push_subscriptions table behind the filters the functions use.
let rows;
const matches = (row, params) => [...params].every(([key, value]) => {
  if (["select", "order", "limit", "offset", "on_conflict"].includes(key)) return true;
  const [, op, wanted] = value.match(/^(eq|gt|lt)\.(.*)$/);
  return op === "eq" ? String(row[key]) === wanted : op === "gt" ? row[key] > wanted : row[key] < wanted;
});
function table(url, init) {
  const params = url.searchParams;
  if (init.method === "DELETE") { rows = rows.filter(row => !matches(row, params)); return new Response(null, { status: 204 }); }
  if (init.method === "POST") {
    const row = JSON.parse(init.body);
    rows = [...rows.filter(({ endpoint }) => endpoint !== row.endpoint), { id: "new-" + rows.length, ...row }];
    return new Response(null, { status: 201 });
  }
  const [column, direction] = (params.get("order") || "id.asc").split(".");
  const sorted = rows.filter(row => matches(row, params)).sort((a, b) => (a[column] < b[column] ? -1 : 1) * (direction === "desc" ? -1 : 1));
  const offset = Number(params.get("offset") || 0);
  return Response.json(sorted.slice(offset, offset + Math.min(1000, Number(params.get("limit") || 1000))));
}
const device = (n, user_id = "owner-" + n) => ({
  id: String(n).padStart(6, "0"), user_id, endpoint: "https://web.push.apple.com/" + n, p256dh: "fixture", auth: "fixture",
  tz_offset_minutes: 0, updated_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
});
beforeEach(() => {
  vi.clearAllMocks();
  for (const name of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]) {
    vi.stubEnv(name, name === "SUPABASE_URL" ? "https://db.example.test" : "unit-test");
  }
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "owner" });
    if (url.pathname === "/rest/v1/profiles") return Response.json([{ id: "owner" }]);
    if (url.pathname === "/rest/v1/push_subscriptions") return table(url, init);
    return Response.json([]);
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const register = n => subscribe(new Request("https://app.example.test/api/push-subscribe", {
  method: "POST", headers: { authorization: "Bearer test" },
  body: JSON.stringify({ action: "subscribe", subscription: { endpoint: "https://web.push.apple.com/" + n, keys: { p256dh: "fixture", auth: "fixture" } } }),
}));

describe("the list of devices", () => {
  it("keeps an account's newest devices, and leaves other accounts alone", async () => {
    rows = [...Array.from({ length: 15 }, (_, n) => device(n, "owner")), device(900, "someone else")];
    expect((await register("new-phone")).status).toBe(200);
    const mine = rows.filter(row => row.user_id === "owner").map(row => row.endpoint.split("/").pop());
    expect(mine).toHaveLength(MAX_DEVICES);
    expect(mine).toContain("new-phone");
    expect(mine).toContain("14");
    expect(mine).not.toContain("5");
    expect(rows.some(row => row.user_id === "someone else")).toBe(true);
  });

  it("drops nothing from an account within the limit", async () => {
    rows = Array.from({ length: MAX_DEVICES - 1 }, (_, n) => device(n, "owner"));
    await register("one-more");
    expect(rows).toHaveLength(MAX_DEVICES);
  });

  it("still registers a device when the tidying fails", async () => {
    rows = [];
    const database = globalThis.fetch;
    vi.stubGlobal("fetch", async (input, init = {}) => String(input).includes("order=updated_at") ? new Response(null, { status: 500 }) : database(input, init));
    expect((await register("phone")).status).toBe(200);
    expect(rows).toHaveLength(1);
  });

  it("reminds every device, past the first thousand", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T19:30:00Z"));
    rows = Array.from({ length: 1203 }, (_, n) => device(n));
    expect(await (await reminders()).json()).toMatchObject({ scanned: 1203, due: 1203, sent: 1203 });
    expect(new Set(webpush.sendNotification.mock.calls.map(([to]) => to.endpoint)).size).toBe(1203);
  });

  it("counts every athlete for the morning edition, past the first thousand", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T12:15:00Z"));
    rows = Array.from({ length: 1000 }, (_, n) => device(n));
    expect(await (await courier()).json()).toMatchObject({ ok: true, users: 1000 });
    rows = Array.from({ length: 1203 }, (_, n) => device(n));
    expect(await (await courier()).json()).toMatchObject({ ok: true, users: 1203 });
  });
});
