// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { config as checkout } from "../store-sandbox/functions/pro-subscription.mjs";
import { config as notifications } from "../store-sandbox/functions/pro-store-notifications.mjs";

it("builds a dedicated status page and only the two V2 store routes on store-sandbox", () => {
  const config = readFileSync("netlify.toml", "utf8");
  const section = config.match(/^\[context\.store-sandbox\]([^[]+)/m)[1];
  expect(section).toContain('command = "node scripts/check-store-sandbox.mjs"');
  expect(section).toContain('publish = "netlify/store-sandbox/public"');
  expect(section).toContain('functions = "netlify/store-sandbox/functions"');
  expect(section).toContain('edge_functions = "netlify/store-sandbox/edge-functions"');
  expect(config).not.toMatch(/^\[\[(redirects|edge_functions)\]\]/m);
  execFileSync(process.execPath, ["scripts/check-store-sandbox.mjs"]);
  expect(checkout).toEqual({ path: "/api/pro-subscription" });
  expect(notifications).toEqual({ path: "/api/pro-store-notifications" });
  const page = readFileSync("netlify/store-sandbox/public/index.html", "utf8");
  expect(page).toContain("0vertrained TestFlight");
  expect(page).not.toMatch(/<script|<iframe|<link|https?:\/\//i);
});

it("keeps the full website’s SPA fallback and account API rewrites in its own publish directory", () => {
  const routes = readFileSync("public/_redirects", "utf8").split("\n").filter(line => line && !line.startsWith("#"))
    .map(line => line.trim().split(/\s+/));
  expect(routes).toContainEqual(["/api/account-delete", "/.netlify/functions/account-delete", "200"]);
  expect(routes).toContainEqual(["/api/account-recovery", "/.netlify/functions/account-recovery", "200"]);
  expect(routes.at(-1)).toEqual(["/*", "/index.html", "200"]);
});
