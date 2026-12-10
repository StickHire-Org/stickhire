/**
 * The worker process: `pnpm worker`. Runs separately from the web app and
 * is the only process that talks to Docker (ADR 005).
 *
 * - Sandbox runs: polls the code_runs queue and runs up to RUNNER_CONCURRENCY at once.
 * - Every minute: ends sessions whose time is up (pg-boss schedule).
 * - Daily at 03:00 UTC: deletes data past retention (pg-boss schedule).
 * - Daily at 08:00 London time: emails the outcome questions that are due.
 * - Hourly: carries out pending erasure requests (promised within 30 days).
 * - Every 5 minutes: works out scores the worker missed. Safe to repeat.
 * - Every minute: checks the sandbox host and the run queue, and emails
 *   OPS_ALERT_EMAIL about outages (ADR 013). Required on a deployed worker.
 *
 * Candidate code runs on the sandbox host when SANDBOX_URL is set (ADR 012),
 * and in local Docker otherwise. A deployed worker (DEPLOY_ENV set) refuses
 * to start without the sandbox host: it holds the database credentials, so
 * it must never run candidate code itself.
 * - Daily at 04:00 London time, only while pooling is on: copies settled
 *   placements into the pool. The key is read once here and never logged.
 */
import { PgBoss } from "pg-boss";
import { createDb } from "@/db/client";
import { env } from "@/lib/env";
import { TIME_ZONE } from "@/lib/london";
import { processErasureRequests } from "@/lib/erasure";
import { sendDueOutcomePrompts, smtpMailer } from "@/lib/outcomes";
import { copyDuePlacements, isErasureRace } from "@/lib/pooling/copy";
import { poolingEnabled, poolingKey } from "@/lib/pooling/key";
import { logError, logEvent, logWarn } from "@/lib/log";
import { readFileSync } from "node:fs";
import { workerSandbox } from "@/lib/sandbox/remote-config";
import { checkSandbox } from "@/lib/ops-alerts";
import { remoteRunner, SandboxUnavailable, sandboxHealthy } from "@/lib/sandbox/remote-runner";
import { dockerRuntimes, pullImages, runInSandbox, sandboxProblems } from "@/lib/sandbox/runner";
import { finalizeExpiredSessions, processNextRun, purgeExpiredData, recoverMissingScores, type Runner } from "./handlers";
import { PGBOSS_SCHEMA, QUEUES } from "./queues";

const CONCURRENCY = Number(process.env.RUNNER_CONCURRENCY ?? 2);
const POLL_MS = 500;
/** How long a runner waits after the sandbox host could not take a run. */
const UNAVAILABLE_WAIT_MS = 5_000;

async function main() {
  const { config: sandbox, problems } = workerSandbox(process.env);
  const alertTo = process.env.OPS_ALERT_EMAIL || null;
  if (process.env.DEPLOY_ENV && !alertTo) problems.push("OPS_ALERT_EMAIL must be set on a deployed worker, for outage alerts");
  if (!sandbox || problems.length) throw new Error(`Unsafe sandbox: ${problems.join("; ")}`);
  let runner: Runner;
  let probe: (() => Promise<boolean>) | null = null;
  if (sandbox.kind === "remote") {
    const ca = sandbox.caFile ? readFileSync(sandbox.caFile) : undefined;
    runner = remoteRunner({ url: sandbox.url, signingKey: sandbox.signingKey, ca });
    probe = () => sandboxHealthy(sandbox.url, ca);
  } else {
    // Local development and CI only: workerSandbox() refuses this on a deployed worker.
    const runtimeProblems = sandboxProblems(process.env.DEPLOY_ENV, sandbox.runtime, await dockerRuntimes());
    if (runtimeProblems.length) throw new Error(`Unsafe sandbox: ${runtimeProblems.join("; ")}`);
    console.log("Pulling sandbox images...");
    await pullImages();
    runner = (i) => runInSandbox(i, { runtime: sandbox.runtime });
  }
  const { db, pool } = createDb(env().DATABASE_URL);

  const boss = new PgBoss({ connectionString: env().DATABASE_URL, schema: PGBOSS_SCHEMA, migrate: false, createSchema: false });
  boss.on("error", (err) => logError("pgboss.error", err));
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
  await boss.schedule(QUEUES.scoreRecovery, "*/5 * * * *");
  await boss.work(QUEUES.scoreRecovery, async () => {
    const n = await recoverMissingScores(db);
    if (n) logEvent("scores.recovered", { sessions: n });
  });
  await boss.schedule(QUEUES.sandboxWatch, "* * * * *");
  await boss.work(QUEUES.sandboxWatch, async () => {
    await checkSandbox(db, { probe, mailer: alertTo ? mailer : null, to: alertTo });
  });
  await boss.schedule(QUEUES.erasure, "0 * * * *");
  await boss.work(QUEUES.erasure, async () => {
    const done = await processErasureRequests(db);
    if (done.length) console.log(`Erasure: ${done.length} request(s) carried out`);
  });
  if (poolingEnabled()) {
    // Fails here, at start-up, if the key is missing or too short.
    const key = poolingKey();
    await boss.schedule(QUEUES.poolingCopy, "0 4 * * *", undefined, { tz: TIME_ZONE });
    await boss.work(QUEUES.poolingCopy, async () => {
      try {
        const n = await copyDuePlacements(db, key);
        console.log(`Pooling: ${n} placement(s) copied`);
      } catch (err) {
        // An erasure request arrived mid-run: nothing was copied; tomorrow's run leaves that placement out.
        if (isErasureRace(err)) console.log("Pooling: skipped, erasure request arrived");
        else throw err;
      }
    });
  } else {
    await boss.unschedule(QUEUES.poolingCopy);
  }

  let stopping = false;
  const loops = Array.from({ length: CONCURRENCY }, async () => {
    while (!stopping) {
      try {
        const worked = await processNextRun(db, runner);
        if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
      } catch (err) {
        if (err instanceof SandboxUnavailable) {
          logWarn("sandbox.unavailable", { reason: err.message });
          await new Promise((r) => setTimeout(r, UNAVAILABLE_WAIT_MS));
          continue;
        }
        logError("run_loop.failed", err);
        await new Promise((r) => setTimeout(r, POLL_MS * 4));
      }
    }
  });
  const where = sandbox.kind === "remote" ? `sandbox host ${new URL(sandbox.url).host}` : `local Docker${sandbox.runtime ? `, runtime ${sandbox.runtime}` : ""}`;
  console.log(`Worker ready: ${CONCURRENCY} sandbox runner(s), ${where}`);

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
  logError("worker.stopped", err);
  process.exit(1);
});
