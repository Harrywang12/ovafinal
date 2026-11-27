import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  retries: 0,
  workers: 2,
  reporter: "line",
  use: {
    baseURL: "http://localhost:3011",
    // The auth fixture runs locally; production CSP only allows Supabase HTTPS.
    bypassCSP: true,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["iPhone 13"], browserName: "chromium" } },
  ],
  webServer: [
    { command: "node tests/e2e/fixtures/auth-server.mjs", url: "http://127.0.0.1:54399/health", reuseExistingServer: false },
    { command: "npm run dev -- --port 3011", url: "http://localhost:3011", reuseExistingServer: false, timeout: 120_000,
      env: { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54399", NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key", SUPABASE_URL: "http://127.0.0.1:54399", SUPABASE_ANON_KEY: "test-anon-key", SUPABASE_SERVICE_KEY: "test-service-key", DEEPSEEK_API_KEY: "test-deepseek-key" } },
  ],
});
