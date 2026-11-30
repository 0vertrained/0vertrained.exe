import { readdirSync } from "node:fs";
import assert from "node:assert/strict";

const site = new URL("../netlify/store-sandbox/", import.meta.url);
assert.deepEqual(readdirSync(site).sort(), ["functions", "public"]);
assert.deepEqual(readdirSync(new URL("public/", site)).sort(), ["index.html"]);
assert.deepEqual(readdirSync(new URL("functions/", site)).sort(), ["pro-store-notifications.mjs", "pro-subscription.mjs"]);
console.log("TestFlight deployment contains the status page and two subscription functions.");
