import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build, loadEnv } from "vite";

const outDir = process.argv[2];
if (!outDir) throw new Error("Pass a build output directory.");
const env = loadEnv("ios", process.cwd(), "VITE_");
const origin = env.VITE_IOS_API_ORIGIN || "https://0vertrained.netlify.app";
if (!["https://0vertrained.netlify.app", "https://ios--0vertrained.netlify.app"].includes(origin)) {
  throw new Error("VITE_IOS_API_ORIGIN must be a first-party 0vertrained API origin.");
}
const project = new URL(env.VITE_SUPABASE_URL || "about:blank");
const key = env.VITE_SUPABASE_ANON_KEY || "";
const parts = key.split(".");
let role;
if (parts.length === 3) {
  try { role = JSON.parse(Buffer.from(parts[1], "base64url")).role; } catch { /* invalid public key */ }
}
if (project.protocol !== "https:" || project.username || project.password || !(key.startsWith("sb_publishable_") || role === "anon")) {
  throw new Error("Configure VITE_SUPABASE_URL and the public VITE_SUPABASE_ANON_KEY in .env.ios.local before building App. See ios/README.md.");
}
if (env.VITE_DEMO_MODE === "true") throw new Error("The public iPhone app requires live account mode.");
const config = JSON.parse(readFileSync("ios/App/App/capacitor.config.json", "utf8"));
if (config.server?.url || config.webDir !== "dist") throw new Error("The public iPhone UI must be packaged locally.");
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
  mode: "ios",
  build: { target: "safari16.4", outDir: resolve(outDir), emptyOutDir: true },
  plugins: [{
    name: "ios-bundle-content-policy",
    transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: policy }, injectTo: "head-prepend" }],
  }],
});
