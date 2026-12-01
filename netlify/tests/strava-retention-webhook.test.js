// Strava's unsigned webhook refuses everything until both its path secret and
// subscription id are configured, and raw provider samples are deleted once
// their retain_until passes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import strava from "../functions/strava-auth.js";
import prefetch from "../functions/wearable-prefetch.js";
import { encryptSecret, purgeExpiredRawPayloads } from "../functions/_provider-standard.js";

const origin = "https://0vertrained.netlify.app";
const secret = "a-long-random-path-secret";
const event = { object_type: "activity", aspect_type: "create", owner_id: 777, object_id: 42, subscription_id: 9 };
let log;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://db.example.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "retention-test-encryption-key");
  vi.stubEnv("STRAVA_CLIENT_ID", "s");
  vi.stubEnv("STRAVA_CLIENT_SECRET", "ss");
  vi.stubEnv("STRAVA_REDIRECT_URI", origin + "/api/strava/callback");
  vi.stubEnv("STRAVA_WEBHOOK_VERIFY_TOKEN", "verify-me");
  vi.stubEnv("STRAVA_WEBHOOK_SECRET", "");
  vi.stubEnv("STRAVA_SUBSCRIPTION_ID", "");
  log = [];
  vi.stubGlobal("fetch", vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    log.push({ method: (init.method || "GET").toUpperCase(), url });
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "athlete-1" });
    if (url.pathname === "/rest/v1/connected_accounts") {
      return Response.json([{ user_id: "athlete-1", provider: "strava", status: "connected", provider_user_id: "777",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        access_token_ciphertext: encryptSecret("access"), refresh_token_ciphertext: encryptSecret("refresh") }]);
    }
    if (url.host === "www.strava.com") return Response.json(url.pathname.endsWith("/activities") ? [{ id: 1, start_date: "2026-11-30T07:00:00Z" }] : { id: 42 });
    return Response.json([]);
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const post = path => strava(new Request(origin + path, { method: "POST", body: JSON.stringify(event), headers: { "content-type": "application/json" } }));
const handshake = path => strava(new Request(origin + path + "?hub.verify_token=verify-me&hub.challenge=abc", { method: "GET" }));

describe("Strava webhook configuration", () => {
  it("refuses events and the subscription handshake while the path secret is unset", async () => {
    vi.stubEnv("STRAVA_SUBSCRIPTION_ID", "9");
    expect((await post("/api/strava/webhook")).status).toBe(404);
    expect((await post("/api/strava/webhook/anything")).status).toBe(404);
    expect((await handshake("/api/strava/webhook")).status).toBe(404);
    expect(log).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("STRAVA_WEBHOOK_SECRET"));
  });

  it("answers the handshake on the secret path but refuses events until the subscription id is set", async () => {
    vi.stubEnv("STRAVA_WEBHOOK_SECRET", secret);
    expect((await (await handshake("/api/strava/webhook/" + secret)).json())["hub.challenge"]).toBe("abc");
    expect((await post("/api/strava/webhook/" + secret)).status).toBe(403);
    expect(log).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("STRAVA_SUBSCRIPTION_ID"));
  });

  it("accepts this subscription's events on the secret path once both are set", async () => {
    vi.stubEnv("STRAVA_WEBHOOK_SECRET", secret);
    vi.stubEnv("STRAVA_SUBSCRIPTION_ID", "9");
    expect((await post("/api/strava/webhook/" + secret)).status).toBe(200);
    vi.stubEnv("STRAVA_SUBSCRIPTION_ID", "10");
    expect((await post("/api/strava/webhook/" + secret)).status).toBe(403);
  });
});

describe("raw provider payload retention", () => {
  const purges = () => log.filter(call => call.method === "DELETE" && call.url.pathname === "/rest/v1/provider_raw_payloads");

  it("deletes the athlete's expired raw samples after storing a new one", async () => {
    const response = await strava(new Request(origin + "/api/strava/sync?days=7", { method: "POST", headers: { authorization: "Bearer session" } }));
    expect(response.status).toBe(200);
    const insert = log.findIndex(call => call.method === "POST" && call.url.pathname === "/rest/v1/provider_raw_payloads");
    const [purge] = purges();
    expect(log.indexOf(purge)).toBeGreaterThan(insert);
    expect(purge.url.searchParams.get("user_id")).toBe("eq.athlete-1");
    expect(purge.url.searchParams.get("retain_until")).toMatch(/^lt\.\d{4}-\d{2}-\d{2}T/);
  });

  it("deletes every athlete's expired raw samples from the hourly job", async () => {
    const body = await (await prefetch(new Request(origin + "/.netlify/functions/wearable-prefetch", { method: "POST" }))).json();
    expect(body.rawPayloadsPurged).toBe(true);
    const [purge] = purges();
    expect(purge.url.searchParams.has("user_id")).toBe(false);
    expect(purge.url.searchParams.get("retain_until")).toMatch(/^lt\./);
  });

  it("never throws when the purge fails", async () => {
    fetch.mockRejectedValueOnce(new Error("offline"));
    expect(await purgeExpiredRawPayloads("https://db.example.test", "service", { userId: "athlete-1" })).toBe(false);
    fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect(await purgeExpiredRawPayloads("https://db.example.test", "service")).toBe(false);
    expect(await purgeExpiredRawPayloads("", "service")).toBe(false);
  });
});
