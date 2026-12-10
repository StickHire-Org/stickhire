import { randomBytes } from "node:crypto";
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
  // One worker: tests sign in as the same seeded users, and parallel
  // sign-ins would race for the newest magic link in Mailpit.
  workers: 1,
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
  webServer: [
    {
      command: `pnpm start -p ${PORT}`,
      url: `${BASE_URL}/signin`,
      // Magic links must point at the test server. Pooling is switched on
      // with a throwaway key made for this run (synthetic data only), so
      // the pooled report page can be tested.
      // Rate limits are relaxed: the tests sign in as the same synthetic
      // users many times. The CSP mode is report-only unless CSP_MODE is
      // set; tests/e2e/fixtures.ts fails any test with a violation.
      env: {
        AUTH_URL: BASE_URL,
        POOLING_ENABLED: "true",
        POOLING_KEY: randomBytes(32).toString("base64"),
        RATE_LIMIT_RELAXED: "true",
        CSP_MODE: process.env.CSP_MODE ?? "report-only",
      },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      // The worker runs candidates' tests in the Docker sandbox (ADR 005).
      // It has no port, so Playwright waits for its ready line.
      command: "pnpm worker",
      wait: { stdout: /Worker ready/ },
      // Pulling the sandbox images can take a while on a fresh machine.
      timeout: 300_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
