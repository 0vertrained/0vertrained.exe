import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4187";

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: Boolean(process.env.CI),
  use: { ...devices["iPhone 13"], browserName: "webkit", baseURL, serviceWorkers: "block", trace: "retain-on-failure" },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 4187 --strictPort",
    env: { VITE_DEMO_MODE: "true" },
    url: baseURL,
    reuseExistingServer: false,
  },
});
