import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit and integration tests. Integration tests use the separate
// stickhire_test database, which tests/helpers/global-setup.ts resets.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    globalSetup: ["tests/helpers/global-setup.ts"],
    // Integration test files share one database, so run files one at a time.
    fileParallelism: false,
    env: {
      // A test-only value for the keys derived from AUTH_SECRET (rate limits, erasure restore codes).
      AUTH_SECRET: process.env.AUTH_SECRET ?? "test-only-auth-secret-not-used-anywhere-else-0000",
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? "postgres://stickhire_app:stickhire_app_local_only@localhost:5433/stickhire_test",
      TEST_DATABASE_OWNER_URL:
        process.env.TEST_DATABASE_OWNER_URL ?? "postgres://stickhire:stickhire_local_only@localhost:5433/stickhire_test",
    },
  },
});
