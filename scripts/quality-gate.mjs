#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPLAY_BASELINE } from "../evals/historical-replay.mjs";

const checks = [];
const run = (label, command, args, options = {}) => {
  process.stdout.write(`\n▶ ${label}\n`);
  const result = spawnSync(command, args, { stdio: "inherit", shell: false, env: { ...process.env, ...(options.env || {}) } });
  if (result.status !== 0) {
    console.error(`❌ ${label} failed`);
    process.exit(result.status || 1);
  }
  checks.push(`✅ ${label}`);
};

run("tests passed", "npm", ["run", "test"]);
if (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_OS === "Linux") {
  run("WebKit test browser installed", "npx", ["playwright", "install", "--with-deps", "webkit"]);
}
run("mobile WebKit end-to-end tests passed", "npm", ["run", "test:e2e"]);
if (spawnSync("swiftc", ["--version"], { stdio: "ignore" }).status === 0) {
  run("WHOOP Bluetooth protocol fixtures passed", "npm", ["run", "test:whoop-bluetooth"]);
  run("Apple Watch workout fixtures passed", "npm", ["run", "test:watch-workouts"]);
} else {
  console.log("Swift compiler unavailable. Skipping native WHOOP protocol fixtures.");
}
// GitHub checks out one commit. Fetch just the frozen baseline when missing.
// The replay command itself stays offline, including when reading an athlete's backup.
if (process.env.GITHUB_ACTIONS === "true" && spawnSync("git", ["cat-file", "-e", REPLAY_BASELINE + "^{commit}"]).status !== 0) {
  run("historical baseline available", "git", ["fetch", "--no-tags", "--depth=1", "origin", REPLAY_BASELINE]);
}
run("historical replay passed", process.execPath, ["--test", "evals/historical-replay.test.mjs", "evals/replay-strength.test.mjs"]);
// Static analysis. Rule ERRORS fail the gate (no-undef caught two
// real ReferenceErrors on its first run); warnings inform but don't block.
run("lint passed", "npm", ["run", "lint"]);
// App Store Connect rejects a native bundle that calls a required-reason API
// its PrivacyInfo.xcprivacy does not declare. No Xcode needed.
run("native privacy manifests complete", process.execPath, ["scripts/check-privacy-manifests.mjs"]);
run("production build passed", "npm", ["run", "build"]);
run("demo build passed", "npm", ["run", "build"], { env: { VITE_DEMO_MODE: "true" } });

process.stdout.write("\n▶ secret scan\n");
const secretPatterns = [
  /SUPABASE_SERVICE_ROLE_KEY/i,
  /OURA_CLIENT_SECRET/i,
  /ANTHROPIC_API_KEY/i,
  /refresh_token/i,
  /sk-ant/i,
  // \b: require a boundary before "sk-" so a hashed asset name that happens
  // to contain "…sk-…" cannot match this generic key shape. Real keys
  // ("sk-proj-…", "sk-ant-…") follow a quote, space, or delimiter, so the
  // boundary is always present for them.
  /\bsk-[A-Za-z0-9_-]{20,}/,
];
const scanFiles = [];
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path);
    else scanFiles.push(path);
  }
}
walk("dist");
const hits = [];
for (const file of scanFiles) {
  const text = readFileSync(file, "utf8");
  for (const pattern of secretPatterns) {
    if (pattern.test(text)) hits.push(`${file}: ${pattern}`);
  }
}
if (hits.length) {
  console.error("❌ secret scan failed");
  console.error(hits.join("\n"));
  process.exit(1);
}
checks.push("✅ secret scan clean");

process.stdout.write("\n▶ deploy artifact validation\n");
if (!existsSync("dist/index.html")) {
  console.error("❌ dist/index.html missing");
  process.exit(1);
}
const assets = existsSync("dist/assets") ? readdirSync("dist/assets") : [];
if (!assets.some(name => name.endsWith(".js"))) {
  console.error("❌ dist/assets JS bundle missing");
  process.exit(1);
}
checks.push("✅ deploy artifact ready");

console.log("\nQuality gate complete:");
for (const check of checks) console.log(check);
