import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// package.json is the single source of truth for the app version.
// appMeta.js consumes it via this define; public/sw.js is stamped from it by
// scripts/sync-version.mjs (prebuild) and drift fails versionSync.test.js.
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  plugins: [react(), {
    name: "offline-workout-assets",
    apply: "build",
    writeBundle(options, bundle) {
      // Include lazy workout screens and their dependencies even if the athlete
      // has never opened them. Fonts and large optional media can load on demand.
      const assets = Object.keys(bundle).filter(name => /^assets\/.*\.(js|css)$/.test(name)).sort().map(name => "/" + name);
      const list = JSON.stringify(assets);
      const revision = createHash("sha256").update(list).digest("hex").slice(0, 16);
      const worker = readFileSync(new URL("./public/sw.js", import.meta.url), "utf8")
        .replace("const OFFLINE_ASSETS = [];", () => "const OFFLINE_ASSETS = " + list + ";")
        .replace('const BUILD_REVISION = "";', 'const BUILD_REVISION = "-' + revision + '";');
      writeFileSync(resolve(options.dir, "sw.js"), worker);
    },
  }],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    outDir: "dist",
  },
});
