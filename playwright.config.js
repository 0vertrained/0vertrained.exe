import { defineConfig, devices } from "@playwright/test";

const demoURL = "http://127.0.0.1:4187";
const publicURL = "http://127.0.0.1:4188";

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: Boolean(process.env.CI),
  use: { ...devices["iPhone 13"], browserName: "webkit", serviceWorkers: "block", trace: "retain-on-failure" },
  projects: [
    { name: "training", testIgnore: "landing.spec.js", use: { baseURL: demoURL } },
    { name: "public", testMatch: "landing.spec.js", use: { baseURL: publicURL } },
  ],
  webServer: [
    {
      command: "npm run dev -- --host 127.0.0.1 --port 4187 --strictPort",
      env: { VITE_DEMO_MODE: "true", VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "" },
      url: demoURL,
      reuseExistingServer: false,
    },
    {
      command: "npm run dev -- --host 127.0.0.1 --port 4188 --strictPort",
      // Public status requests are fulfilled by the test on this same origin.
      env: { VITE_DEMO_MODE: "false", VITE_SUPABASE_URL: publicURL, VITE_SUPABASE_ANON_KEY: "e2e-synthetic" },
      url: publicURL,
      reuseExistingServer: false,
    },
  ],
});
