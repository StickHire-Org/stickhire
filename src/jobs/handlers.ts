import { and, desc, eq, sql } from "drizzle-orm";
import { type Tx, withAgency, withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { assessments, assessmentSessions, codeRuns, taskTemplateVersions, telemetryEvents } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { logError } from "@/lib/log";
import { poolingEnabled } from "@/lib/pooling/key";
import { afterSessionEnded, DEADLINE_GRACE_SECONDS } from "@/lib/candidate-session";
import type { HiddenTestsResult } from "@/lib/scoring/features";
import { storeSessionFeatures } from "@/lib/scoring/store";
import { SandboxUnavailable } from "@/lib/sandbox/remote-runner";
import { runInSandbox, type SandboxInput, type SandboxResult } from "@/lib/sandbox/runner";

/**
 * The worker's jobs, written as plain functions so tests can call them
 * directly. src/jobs/worker.ts wires them to pg-boss and a polling loop.
 */

export type Runner = (input: SandboxInput) => Promise<SandboxResult>;

/**
 * Claims the oldest queued code run (any agency) and runs it in the
 * sandbox. Returns false when the queue is empty. Throws
 * SandboxUnavailable, after putting the run back in the queue, when the
 * sandbox host could not take it.
 *
 * For a candidate's own run, RUN and TEST_RESULT telemetry events are
 * written from the result, on the server, so the candidate's browser
 * cannot fake them.
 */
/** How many sandbox runs one agency may have running at once, so one agency cannot fill every runner. */
export const MAX_RUNS_PER_AGENCY = runsPerAgency(process.env.MAX_RUNS_PER_AGENCY);

/** A positive whole number, or 2. An empty or invalid value must not become 0, which would stop every run. */
export function runsPerAgency(value: string | undefined): number {
  const n = Number(value);
  return value && Number.isInteger(n) && n > 0 ? n : 2;
}

export async function processNextRun(
  database: Db,
  runner: Runner = (i) => runInSandbox(i),
  maxPerAgency = MAX_RUNS_PER_AGENCY,
): Promise<boolean> {
  const claimed = await database.execute<{ run_id: string; agency_id: string; attempt: number }>(
    sql`select run_id, agency_id, attempt from claim_code_run(${maxPerAgency})`,
  );
  const job = claimed.rows[0];
  if (!job) return false;

  const run = await withAgency(database, job.agency_id, async (tx) => {
    const [row] = await tx
      .select({ run: codeRuns, language: taskTemplateVersions.language })
      .from(codeRuns)
      .innerJoin(assessmentSessions, eq(assessmentSessions.sessionId, codeRuns.sessionId))
      .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
      .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
      .where(eq(codeRuns.id, job.run_id));
    return row;
  });
  if (!run) return true;

  let result: SandboxResult;
  try {
    result = await runner({
      language: run.language,
      solution: run.run.solution,
      tests: run.run.tests,
      hidden: run.run.kind === "submission",
    });
  } catch (err) {
    if (err instanceof SandboxUnavailable) {
      // The code never ran (ADR 012): back to the queue, attempt given back.
      // Rethrown so the worker loop waits before claiming again.
      await database.execute(sql`select release_code_run(${job.run_id}, ${job.attempt})`);
      throw err;
    }
    logError("sandbox.failed", err, { runId: job.run_id });
    result = { status: "error", passCount: 0, failCount: 0, durationMs: 0, output: "The sandbox could not run this code." };
  }

  const finishedAt = new Date();
  await withAgency(database, job.agency_id, async (tx) => {
    // Only the current claim may finish the run. If this runner was too
    // slow and the run was claimed again, its late result is dropped, so a
    // run never produces two sets of telemetry or two scores.
    const updated = await tx
      .update(codeRuns)
      .set({
        status: result.status,
        passCount: result.passCount,
        failCount: result.failCount,
        durationMs: result.durationMs,
        output: result.output,
        finishedAt,
      })
      .where(and(eq(codeRuns.id, job.run_id), eq(codeRuns.status, "running"), eq(codeRuns.attempts, job.attempt)))
      .returning({ id: codeRuns.id });
    if (updated.length === 0) return;
    if (run.run.kind === "candidate") {
      const base = { sessionId: run.run.sessionId, agencyId: job.agency_id, eventTime: finishedAt, area: "editor" as const };
      await tx.insert(telemetryEvents).values([
        { ...base, eventType: "RUN", runStatus: result.status, durationMs: result.durationMs },
        { ...base, eventType: "TEST_RESULT", passCount: result.passCount, failCount: result.failCount },
      ]);
    } else {
      // The hidden tests have finished: work out the session's scoring features and flags.
      await storeSessionFeatures(tx, run.run.sessionId, job.agency_id, {
        status: result.status,
        passed: result.passCount,
        failed: result.failCount,
      });
    }
  });
  return true;
}

/**
 * Ends every session whose time limit passed more than the grace period
 * ago, and queues their submission runs. Every minute.
 */
export async function finalizeExpiredSessions(database: Db, now = new Date()): Promise<number> {
  const ended = await database.execute<{ session_id: string; agency_id: string }>(
    sql`select session_id, agency_id from finalize_expired_sessions(${now}, ${`${DEADLINE_GRACE_SECONDS} seconds`}::interval)`,
  );
  for (const row of ended.rows) {
    await withAgency(database, row.agency_id, (tx) => afterSessionEnded(tx, row.session_id, row.agency_id, "time_expired"));
  }
  return ended.rows.length;
}

/**
 * Works out scores for ended sessions that never got them: the worker
 * stopped between a hidden-test run and storing the features, or the run
 * failed for good. Uses the latest finished hidden-test result (an error
 * if the runner gave up), or "no hidden tests". Every few minutes.
 *
 * Safe to repeat: storeSessionFeatures keeps a session's first result,
 * and flags are unique per session, rule and rules version.
 */
export async function recoverMissingScores(database: Db, now = new Date()): Promise<number> {
  const due = await database.execute<{ session_id: string; agency_id: string }>(
    sql`select session_id, agency_id from sessions_needing_scores(${now})`,
  );
  for (const row of due.rows) {
    await withAgency(database, row.agency_id, async (tx) => {
      const [last] = await tx
        .select()
        .from(codeRuns)
        .where(and(eq(codeRuns.sessionId, row.session_id), eq(codeRuns.kind, "submission")))
        .orderBy(desc(codeRuns.createdAt))
        .limit(1);
      const hidden: HiddenTestsResult = !last
        ? { status: "none" }
        : last.status === "passed" || last.status === "failed"
          ? { status: last.status, passed: last.passCount ?? 0, failed: last.failCount ?? 0 }
          : { status: last.status === "timeout" ? "timeout" : "error", passed: 0, failed: 0 };
      await storeSessionFeatures(tx, row.session_id, row.agency_id, hidden);
    });
  }
  return due.rows.length;
}

/** What the retention job deleted, per agency (null: entries that belong to no agency). */
export interface Purged {
  agencyId: string | null;
  telemetryDeleted: number;
  workDeleted: number;
  placementsDeleted: number;
  sessionsDeleted: number;
  linksDeleted: number;
  auditDeleted: number;
  erasureRequestsDeleted: number;
  erasureRestoreCodesDeleted: number;
  rateLimitsDeleted: number;
}

const KIND_FIELDS: Record<string, keyof Omit<Purged, "agencyId">> = {
  telemetry: "telemetryDeleted",
  work: "workDeleted",
  placements: "placementsDeleted",
  sessions: "sessionsDeleted",
  links: "linksDeleted",
  audit: "auditDeleted",
  erasure_requests: "erasureRequestsDeleted",
  erasure_restore_codes: "erasureRestoreCodesDeleted",
  rate_limits: "rateLimitsDeleted",
};

/**
 * Deletes data past its retention period and records the counts in each
 * agency's audit log. Daily. The rules are in purge_expired_data()
 * (drizzle/0013): telemetry after 90 days, work after the agency's
 * setting, placements 12 months after the window ends, sessions with
 * their scores after the agency's assessment retention (never while a
 * placement remains), unstarted links 90 days after expiry, and audit
 * entries and finished erasure requests after 24 months.
 *
 * While pooling is on, a placement with a final outcome is kept until it
 * has been copied.
 */
export async function purgeExpiredData(database: Db, now = new Date(), waitForCopy = poolingEnabled()): Promise<Purged[]> {
  const res = await database.execute<{ agency_id: string | null; kind: string; deleted: string }>(
    sql`select agency_id, kind, deleted from purge_expired_data(${now}, ${waitForCopy})`,
  );
  const byAgency = new Map<string | null, Purged>();
  for (const row of res.rows) {
    const entry = byAgency.get(row.agency_id) ?? {
      agencyId: row.agency_id,
      telemetryDeleted: 0,
      workDeleted: 0,
      placementsDeleted: 0,
      sessionsDeleted: 0,
      linksDeleted: 0,
      auditDeleted: 0,
      erasureRequestsDeleted: 0,
      erasureRestoreCodesDeleted: 0,
      rateLimitsDeleted: 0,
    };
    const field = KIND_FIELDS[row.kind];
    if (field) entry[field] += Number(row.deleted);
    byAgency.set(row.agency_id, entry);
  }
  const purged = [...byAgency.values()];
  for (const { agencyId, ...counts } of purged) {
    const audit = (tx: Tx) =>
      recordAudit(tx, { actor: { kind: "system" }, agencyId, action: "retention.purged", metadata: counts });
    await (agencyId ? withAgency(database, agencyId, audit) : withoutAgency(database, audit));
  }
  return purged;
}
