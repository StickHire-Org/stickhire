import { eq, sql } from "drizzle-orm";
import { type Tx, withAgency, withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { assessments, assessmentSessions, codeRuns, taskTemplateVersions, telemetryEvents } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { poolingEnabled } from "@/lib/pooling/key";
import { afterSessionEnded, DEADLINE_GRACE_SECONDS } from "@/lib/candidate-session";
import { storeSessionFeatures } from "@/lib/scoring/store";
import { runInSandbox, type SandboxInput, type SandboxResult } from "@/lib/sandbox/runner";

/**
 * The worker's jobs, written as plain functions so tests can call them
 * directly. src/jobs/worker.ts wires them to pg-boss and a polling loop.
 */

export type Runner = (input: SandboxInput) => Promise<SandboxResult>;

/**
 * Claims the oldest queued code run (any agency) and runs it in the
 * sandbox. Returns false when the queue is empty.
 *
 * For a candidate's own run, RUN and TEST_RESULT telemetry events are
 * written from the result, on the server, so the candidate's browser
 * cannot fake them.
 */
export async function processNextRun(database: Db, runner: Runner = (i) => runInSandbox(i)): Promise<boolean> {
  const claimed = await database.execute<{ run_id: string; agency_id: string }>(sql`select run_id, agency_id from claim_code_run()`);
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
    console.error("Sandbox failure", err);
    result = { status: "error", passCount: 0, failCount: 0, durationMs: 0, output: "The sandbox could not run this code." };
  }

  const finishedAt = new Date();
  await withAgency(database, job.agency_id, async (tx) => {
    await tx
      .update(codeRuns)
      .set({
        status: result.status,
        passCount: result.passCount,
        failCount: result.failCount,
        durationMs: result.durationMs,
        output: result.output,
        finishedAt,
      })
      .where(eq(codeRuns.id, job.run_id));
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
}

const KIND_FIELDS: Record<string, keyof Omit<Purged, "agencyId">> = {
  telemetry: "telemetryDeleted",
  work: "workDeleted",
  placements: "placementsDeleted",
  sessions: "sessionsDeleted",
  links: "linksDeleted",
  audit: "auditDeleted",
  erasure_requests: "erasureRequestsDeleted",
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
