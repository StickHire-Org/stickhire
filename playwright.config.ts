import { defineConfig, devices } from "@playwright/test";

// End-to-end tests run against a production build (pnpm build first) and
// the seeded synthetic data (pnpm db:seed). Magic-link emails are read
// from Mailpit's API.
// A port other than 3000, so tests do not clash with a dev server.
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      // PW_CHANNEL=chrome uses the installed Google Chrome, for machines
      // where Playwright's own Chromium is not available (macOS 12).
      use: { ...devices["Desktop Chrome"], channel: process.env.PW_CHANNEL || undefined },
    },
  ],
  webServer: {
    command: `pnpm start -p ${PORT}`,
    url: `${BASE_URL}/signin`,
    // Magic links must point at the test server.
    env: { AUTH_URL: BASE_URL },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
