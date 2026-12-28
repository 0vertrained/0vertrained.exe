// An auth user created outside the app's signup (past the signup cap) has a
// valid session but no profile row. It may not write telemetry, push
// registrations or wearable snapshots.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import logError from "../functions/log-error.js";
import logEvent from "../functions/log-event.js";
import pushSubscribe from "../functions/push-subscribe.js";
import wearableSnapshot from "../functions/wearable-snapshot.js";

let profile, writes;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://db.example.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  profile = () => Response.json([]);
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "orphan" });
    if (url.pathname === "/rest/v1/profiles") {
      expect(url.searchParams.get("id")).toBe("eq.orphan");
      expect(init.headers.authorization).toBe("Bearer service");
      return profile();
    }
    writes.push({ method: init.method || "GET", path: url.pathname });
    return new Response(null, { status: 201, headers: { "content-range": "0-0/0" } });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const post = (handler, path, body) => handler(new Request("https://app.example.test" + path, {
  method: "POST", headers: { authorization: "Bearer session", "content-type": "application/json" }, body: JSON.stringify(body),
}));
const subscription = { endpoint: "https://web.push.apple.com/device", keys: { p256dh: "fixture", auth: "fixture" } };
const requests = [
  ["log-error", logError, "/api/log-error", { message: "Boom" }],
  ["log-event", logEvent, "/api/log-event", { name: "first_workout_choice_shown", at: "2026-11-29T21:19:40.000Z" }],
  ["push-subscribe", pushSubscribe, "/api/push-subscribe", { action: "subscribe", subscription }],
  ["push preferences", pushSubscribe, "/api/push-subscribe", { action: "prefs", subscription, reminders_enabled: false }],
  ["wearable-snapshot", wearableSnapshot, "/api/wearable/snapshot", { source: "oura", snapshot: { readiness: 82 } }],
];

describe.each(requests)("%s", (_name, handler, path, body) => {
  it("refuses a signed-in user without a profile before writing", async () => {
    const response = await post(handler, path, body);
    expect(response.status).toBe(403);
    expect(writes.filter(write => write.method !== "HEAD")).toEqual([]);
  });

  it("writes for an admitted athlete", async () => {
    profile = () => Response.json([{ id: "orphan" }]);
    const response = await post(handler, path, body);
    expect(response.status).toBeLessThan(300);
    expect(writes.some(write => ["POST", "PATCH"].includes(write.method))).toBe(true);
  });

  it("fails closed when the profile can't be checked", async () => {
    profile = () => new Response(null, { status: 503 });
    expect((await post(handler, path, body)).status).toBe(502);
    expect(writes.filter(write => write.method !== "HEAD")).toEqual([]);
  });
});

it("still lets any signed-in user remove a push registration", async () => {
  const response = await post(pushSubscribe, "/api/push-subscribe", { action: "unsubscribe", subscription });
  expect(response.status).toBe(200);
  expect(writes).toEqual([{ method: "DELETE", path: "/rest/v1/push_subscriptions" }]);
});
