/**
 * Applies pending migrations from ./drizzle. Runs as the database owner
 * (DATABASE_OWNER_URL), because the app role cannot create tables.
 * Usage: pnpm db:migrate
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { PgBoss } from "pg-boss";
import { Pool } from "pg";
import { PGBOSS_SCHEMA, QUEUES } from "../src/jobs/queues";

export async function runMigrations(connectionString: string): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  } finally {
    await pool.end();
  }
  await setUpJobQueues(connectionString);
}

/**
 * Installs or upgrades pg-boss's own schema and creates our queues, as the
 * owner. Then grants the app role what it needs to add and work jobs
 * (rows and functions), but not to change the queue structure.
 */
async function setUpJobQueues(connectionString: string): Promise<void> {
  const boss = new PgBoss({ connectionString, schema: PGBOSS_SCHEMA, supervise: false, schedule: false, migrate: true });
  boss.on("error", (err) => console.error(err));
  await boss.start();
  try {
    for (const name of Object.values(QUEUES)) {
      if (!(await boss.getQueue(name))) await boss.createQueue(name);
    }
  } finally {
    await boss.stop({ graceful: false });
  }

  const pool = new Pool({ connectionString, max: 1 });
  try {
    await pool.query(`
      GRANT USAGE ON SCHEMA ${PGBOSS_SCHEMA} TO stickhire_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${PGBOSS_SCHEMA} TO stickhire_app;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${PGBOSS_SCHEMA} TO stickhire_app;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${PGBOSS_SCHEMA} TO stickhire_app;
    `);
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) {
    console.error("DATABASE_OWNER_URL is not set");
    process.exit(1);
  }
  runMigrations(url)
    .then(() => console.log("Migrations applied"))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
