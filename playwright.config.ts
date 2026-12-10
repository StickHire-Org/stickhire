import { generateKeyPairSync, randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

// End-to-end tests run against a production build (pnpm build first) and
// the seeded synthetic data (pnpm db:seed). Magic-link emails are read
// from Mailpit's API.
// A port other than 3000, so tests do not clash with a dev server.
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE_URL = `http://localhost:${PORT}`;
const SANDBOX_PORT = Number(process.env.E2E_SANDBOX_PORT ?? 3200);

// Every test run goes through the remote sandbox host (ADR 012), as in
// production, with a key pair made for this run only. The host gets the
// public key; the worker gets the private key.
const sandboxKeys = generateKeyPairSync("ed25519");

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
      // The sandbox host: the only process that runs candidate code. Its
      // environment is cleared of the app's secrets, which it refuses to
      // start with. Pulling the sandbox images can take a while.
      command: "pnpm sandbox:serve",
      wait: { stdout: /Sandbox host ready/ },
      env: {
        SANDBOX_PORT: String(SANDBOX_PORT),
        SANDBOX_VERIFY_KEY: sandboxKeys.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
        DATABASE_URL: "",
        DATABASE_OWNER_URL: "",
        AUTH_SECRET: "",
        POOLING_KEY: "",
        EMAIL_SERVER: "",
      },
      timeout: 300_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
    {
      // The worker sends candidates' tests to the sandbox host and never
      // runs them itself. It has no port, so Playwright waits for its ready line.
      command: "pnpm worker",
      wait: { stdout: /Worker ready/ },
      env: {
        SANDBOX_URL: `http://127.0.0.1:${SANDBOX_PORT}`,
        SANDBOX_SIGNING_KEY: sandboxKeys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      },
      timeout: 60_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
