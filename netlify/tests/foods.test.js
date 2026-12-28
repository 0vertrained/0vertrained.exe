// The food search the browser used to do itself: signed-in athletes only, the
// USDA key never leaves the server, and only the fields the app reads come back.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../functions/foods";

const send = (body = { query: "greek yogurt" }, authorization = "Bearer session-a") =>
  handler(new Request("https://example.test/api/foods", { method: "POST", headers: { authorization }, body: JSON.stringify(body) }));
const answer = (value, status = 200) => Response.json(value, { status });
const food = {
  fdcId: 171304, description: "Yogurt, Greek, plain", gtinUpc: "00818290014290", servingSize: 170, servingSizeUnit: "g", brandOwner: "Chobani", ingredients: "MILK",
  foodNutrients: [{ nutrientId: 1008, nutrientName: "Energy", value: 90 }, { nutrientId: 1003, value: 16 }, { nutrientId: 1093, nutrientName: "Sodium", value: 60 }],
};
let upstream, user, profile, usda;
beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://database.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "public-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "server-only");
  vi.stubEnv("USDA_API_KEY", "usda-key");
  vi.stubEnv("VITE_USDA_API_KEY", "");
  user = () => answer({ id: "athlete-a" });
  profile = () => answer([{ id: "athlete-a" }]);
  usda = () => answer({ totalHits: 1, foods: [food] });
  upstream = vi.fn(async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/auth/v1/user") return user();
    if (url.pathname === "/rest/v1/profiles") return profile();
    if (url.host === "api.nal.usda.gov") return usda();
    throw new Error("Unexpected request: " + url);
  });
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const asked = () => upstream.mock.calls.filter(([input]) => String(input).startsWith("https://api.nal.usda.gov/"));

describe("a food search", () => {
  it("asks USDA with the server's key and returns only what the app reads", async () => {
    const response = await send();
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("usda-key");
    expect(JSON.parse(text)).toEqual({ foods: [{
      description: "Yogurt, Greek, plain", gtinUpc: "00818290014290", servingSize: 170, servingSizeUnit: "g",
      foodNutrients: [{ nutrientId: 1008, value: 90 }, { nutrientId: 1003, value: 16 }],
    }] });
    const [[address, init]] = asked();
    expect(new URL(address).searchParams.get("api_key")).toBe("usda-key");
    expect(JSON.parse(init.body)).toMatchObject({ query: "greek yogurt", pageSize: 8 });
    // Nothing about the athlete goes along.
    expect(JSON.stringify(init)).not.toMatch(/athlete-a|session-a/);
  });

  it("looks a barcode up among branded foods, by its digits", async () => {
    expect((await send({ barcode: "8182-9001 4290" })).status).toBe(200);
    expect(JSON.parse(asked()[0][1].body)).toEqual({ query: "818290014290", dataType: ["Branded"], pageSize: 5 });
  });

  it("still finds the key under the name it had in the browser", async () => {
    vi.stubEnv("USDA_API_KEY", "");
    vi.stubEnv("VITE_USDA_API_KEY", "older-name");
    await send();
    expect(new URL(asked()[0][0]).searchParams.get("api_key")).toBe("older-name");
  });

  it.each([
    ["no session", {}, "", undefined, 401],
    ["a session that ended", { user: () => answer({}, 401) }, "Bearer session-a", undefined, 401],
    ["an account without a profile", { profile: () => answer([]) }, "Bearer session-a", undefined, 403],
    ["a profile that can't be checked", { profile: () => answer({}, 503) }, "Bearer session-a", undefined, 502],
    ["one letter", {}, "Bearer session-a", { query: "y" }, 400],
    ["a novel", {}, "Bearer session-a", { query: "y".repeat(101) }, 400],
    ["a barcode that isn't one", {}, "Bearer session-a", { barcode: "12" }, 400],
  ])("doesn't ask USDA with %s", async (_name, replies, token, body, status) => {
    if (replies.user) user = replies.user;
    if (replies.profile) profile = replies.profile;
    expect((await send(body, token)).status).toBe(status);
    expect(asked()).toEqual([]);
  });

  it.each([
    ["a key USDA refuses", () => answer({ error: "usda-key is over" }, 403), 501],
    ["USDA's hourly limit", () => answer({}, 429), 429],
    ["USDA failing", () => answer({}, 500), 502],
    ["USDA not answering", () => { throw Object.assign(new Error("slow"), { name: "TimeoutError" }); }, 504],
    ["no connection to USDA", () => { throw new Error("offline"); }, 502],
  ])("says what the app needs to know about %s, and no more", async (_name, reply, status) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    usda = reply;
    const response = await send();
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("usda-key");
  });

  it("says it isn't set up without a key", async () => {
    vi.stubEnv("USDA_API_KEY", "");
    expect((await send()).status).toBe(501);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe("the browser's side", () => {
  it.each(["netlify.toml", "scripts/build-ios-web.mjs", "src/FoodSearch.jsx"])("%s no longer names USDA's server or a key for it", path => {
    expect(readFileSync(path, "utf8")).not.toMatch(/nal\.usda\.gov|VITE_USDA_API_KEY/);
  });
});
