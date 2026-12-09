import { Client } from "pg";
import { runMigrations } from "../../scripts/migrate";

/**
 * Rebuilds the test database from the migrations before the test run, so
 * tests always run against exactly what the migrations produce.
 * The grants repeat scripts/db/app-role.sql, because dropping the schema
 * also drops its default privileges.
 */
export default async function setup() {
  const ownerUrl =
    process.env.TEST_DATABASE_OWNER_URL ?? "postgres://stickhire:stickhire_local_only@localhost:5433/stickhire_test";
  if (!ownerUrl.includes("_test")) throw new Error("Refusing to reset a database whose name does not end in _test");

  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query(`
      DROP SCHEMA IF EXISTS drizzle CASCADE;
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
      GRANT USAGE ON SCHEMA public TO stickhire_app;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stickhire_app;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO stickhire_app;
    `);
  } finally {
    await client.end();
  }
  await runMigrations(ownerUrl);
}
