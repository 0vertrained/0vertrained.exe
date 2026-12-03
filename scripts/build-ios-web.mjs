import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build, loadEnv } from "vite";
import { iosArchiveConfig } from "./ios-archive-config.mjs";
import { iosDisplayVersion } from "./ios-display-version.mjs";

const [outDir, capacitorOut] = process.argv.slice(2);
if (!outDir) throw new Error("Pass a build output directory.");
const distribution = process.env.OT_IOS_DISTRIBUTION || "billing-off";
const mode = distribution === "store-sandbox" ? "ios-sandbox" : "ios";
const env = loadEnv(mode, process.cwd(), "VITE_");
const config = JSON.parse(readFileSync("ios/App/App/capacitor.config.json", "utf8"));
const archive = iosArchiveConfig(distribution, env, config);
const { project } = archive;
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
// Local assets don't receive Netlify's HTTP security headers. Constrain scripts
// to the reviewed bundle and allow network data only from the app's providers.
const policy = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "connect-src 'self' " + project.origin + " " + project.origin.replace("https:", "wss:") +
    " https://elevation.nationalmap.gov https://api.nal.usda.gov",
  "img-src 'self' data: blob: https://tile.openstreetmap.org", "media-src 'self' blob: data:",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join("; ");
await build({
  mode,
  define: {
    "import.meta.env.VITE_PRO_BILLING_ENABLED": JSON.stringify(String(archive.billingEnabled)),
    "import.meta.env.VITE_IOS_API_ORIGIN": JSON.stringify(archive.apiOrigin),
    // The app's own version from Xcode (1.0 (2)), not package.json's.
    __APP_VERSION__: JSON.stringify(iosDisplayVersion(process.env, pkg.version)),
  },
  build: { target: "safari16.4", outDir: resolve(outDir), emptyOutDir: true },
  plugins: [{
    name: "ios-bundle-content-policy",
    transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: policy }, injectTo: "head-prepend" }],
  }],
});
if (capacitorOut) writeFileSync(capacitorOut, JSON.stringify(archive.capacitor, null, 2) + "\n");
