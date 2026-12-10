/**
 * The worker process: `pnpm worker`. Runs separately from the web app and
 * is the only process that talks to Docker (ADR 005).
 *
 * - Sandbox runs: polls the code_runs queue and runs up to RUNNER_CONCURRENCY at once.
 * - Every minute: ends sessions whose time is up (pg-boss schedule).
 * - Daily at 03:00 UTC: deletes data past retention (pg-boss schedule).
 * - Daily at 08:00 London time: emails the outcome questions that are due.
 */
import { PgBoss } from "pg-boss";
import { createDb } from "@/db/client";
import { env } from "@/lib/env";
import { TIME_ZONE } from "@/lib/london";
import { sendDueOutcomePrompts, smtpMailer } from "@/lib/outcomes";
import { pullImages, runInSandbox } from "@/lib/sandbox/runner";
import { finalizeExpiredSessions, processNextRun, purgeExpiredData } from "./handlers";
import { PGBOSS_SCHEMA, QUEUES } from "./queues";

const CONCURRENCY = Number(process.env.RUNNER_CONCURRENCY ?? 2);
const RUNTIME = process.env.SANDBOX_RUNTIME || undefined;
const POLL_MS = 500;

async function main() {
  const { db, pool } = createDb(env().DATABASE_URL);
  console.log("Pulling sandbox images...");
  await pullImages();

  const boss = new PgBoss({ connectionString: env().DATABASE_URL, schema: PGBOSS_SCHEMA, migrate: false, createSchema: false });
  boss.on("error", (err) => console.error("pg-boss:", err));
  await boss.start();
  await boss.schedule(QUEUES.finalizeSessions, "* * * * *");
  await boss.schedule(QUEUES.retention, "0 3 * * *");
  await boss.schedule(QUEUES.outcomePrompts, "0 8 * * *", undefined, { tz: TIME_ZONE });
  const mailer = smtpMailer();
  await boss.work(QUEUES.outcomePrompts, async () => {
    const sent = await sendDueOutcomePrompts(db, { mailer, baseUrl: env().AUTH_URL });
    console.log(`Outcome emails: ${sent} sent`);
  });
  await boss.work(QUEUES.finalizeSessions, async () => {
    const n = await finalizeExpiredSessions(db);
    if (n) console.log(`Ended ${n} expired session(s)`);
  });
  await boss.work(QUEUES.retention, async () => {
    const purged = await purgeExpiredData(db);
    console.log(`Retention: ${purged.length} agencies had data deleted`);
  });

  let stopping = false;
  const runner = (i: Parameters<typeof runInSandbox>[0]) => runInSandbox(i, { runtime: RUNTIME });
  const loops = Array.from({ length: CONCURRENCY }, async () => {
    while (!stopping) {
      try {
        const worked = await processNextRun(db, runner);
        if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
      } catch (err) {
        console.error("Run loop:", err);
        await new Promise((r) => setTimeout(r, POLL_MS * 4));
      }
    }
  });
  console.log(`Worker ready: ${CONCURRENCY} sandbox runner(s)${RUNTIME ? `, runtime ${RUNTIME}` : ""}`);

  const shutdown = async () => {
    stopping = true;
    await Promise.all(loops);
    await boss.stop();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
