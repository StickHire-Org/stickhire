import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  assessmentLinks,
  assessmentSessions,
  codeRuns,
  erasureRequests,
  erasureRestoreCodes,
  integrityFlags,
  outcomePrompts,
  rateLimits,
  sessionFeatures,
  telemetryEvents,
} from "@/db/schema";
import { processNextRun, purgeExpiredData, recoverMissingScores, type Runner } from "@/jobs/handlers";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { submitSession } from "@/lib/candidate-session";
import { exportRestoreCodes, processErasureRequests, reapplyErasures, requestErasure } from "@/lib/erasure";
import { type OutcomeEmail, recordPlacement, sendDueOutcomePrompts } from "@/lib/outcomes";
import { allow, LIMITS } from "@/lib/rate-limit";
import { getCandidateReport } from "@/lib/reports";
import { appDb, makeAgency, makeAssessment, ownerDb } from "../helpers/db";

/** Phase 7 hardening (ADR 011). Synthetic data only. */

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true };
const HIDDEN = "def test_hidden():\n    assert True\n";

describe("rate limits", () => {
  it("refuses requests over the limit in a window, and counts the next window afresh", async () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 250)}`;
    const t0 = new Date("2026-12-10T10:00:00Z");
    const { max } = LIMITS.signinIp;
    const results = [];
    for (let i = 0; i <= max; i++) results.push(await allow(appDb, "signinIp", ip, t0));
    expect(results.slice(0, max).every(Boolean)).toBe(true);
    expect(results[max]).toBe(false);
    expect(await allow(appDb, "signinIp", ip, new Date(t0.getTime() + 3_600_000))).toBe(true);
  });

  it("stores keyed hashes, never the IP address or email address", async () => {
    const email = `limit-${Date.now()}@agency.example`;
    const ip = "203.0.113.77";
    await allow(appDb, "signinEmail", email);
    await allow(appDb, "signinIp", ip);
    const rows = await ownerDb.execute(sql`select * from rate_limits where encode(key_hash, 'escape') like ${`%${email}%`} or encode(key_hash, 'escape') like ${`%${ip}%`}`);
    expect(rows.rows).toHaveLength(0);
    const all = await ownerDb.execute<{ t: string }>(sql`select row_to_json(r)::text as t from rate_limits r`);
    expect(all.rows.some((r) => r.t.includes(email) || r.t.includes(ip))).toBe(false);
  });

  it("deletes old windows on the retention timer", async () => {
    const old = new Date(Date.now() - 2 * 86_400_000);
    await allow(appDb, "cspReportIp", "192.0.2.1", old);
    await purgeExpiredData(appDb, new Date(), false);
    const left = await ownerDb.select().from(rateLimits).where(sql`${rateLimits.windowStart} < now() - interval '1 day'`);
    expect(left).toHaveLength(0);
  });
});

describe("sandbox runs: per-agency cap, recovery and safe repeats", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
  });

  /** A submitted session whose hidden-test run is queued. */
  async function submitted(agency = a) {
    const { assessmentId } = await makeAssessment(agency.agency.id, agency.admin.id, { hiddenTests: HIDDEN });
    const { token } = await inviteCandidate(appDb, agency.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    await submitSession(appDb, token, started.resumeSecret, { solution: "x = 1", tests: "" });
    return started.sessionId;
  }
  const runsOf = (sessionId: string) => ownerDb.select().from(codeRuns).where(eq(codeRuns.sessionId, sessionId));
  const featuresOf = (sessionId: string) => ownerDb.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, sessionId));

  it("never lets one agency hold more than its share of runners", async () => {
    // Clear anything other test files left queued, so only these runs are in play.
    await ownerDb.update(codeRuns).set({ status: "error", finishedAt: new Date() }).where(sql`status in ('queued', 'running')`);
    const mine = [await submitted(a), await submitted(a), await submitted(a), await submitted(b)];
    const claimed: { agency_id: string }[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await appDb.execute<{ run_id: string; agency_id: string }>(sql`select * from claim_code_run(2)`);
      claimed.push(...res.rows);
    }
    expect(claimed.filter((c) => c.agency_id === a.agency.id)).toHaveLength(2);
    expect(claimed.filter((c) => c.agency_id === b.agency.id)).toHaveLength(1);
    const third = (await runsOf(mine[2]!))[0]!;
    expect(third.status).toBe("queued");
    // Tidy up for the next tests.
    await ownerDb.update(codeRuns).set({ status: "error", finishedAt: new Date() }).where(sql`status in ('queued', 'running')`);
  });

  it("queues a lost hidden-test run again, up to 3 attempts, then gives up with an error", async () => {
    const sessionId = await submitted();
    const [run] = await runsOf(sessionId);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await appDb.execute<{ run_id: string; attempt: number }>(sql`select * from claim_code_run(10)`);
      expect(res.rows.find((r) => r.run_id === run!.id)?.attempt).toBe(attempt);
      // The runner "dies": the claim goes stale.
      await ownerDb.update(codeRuns).set({ claimedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(codeRuns.id, run!.id));
    }
    await appDb.execute(sql`select * from claim_code_run(10)`);
    const [after] = await runsOf(sessionId);
    expect(after).toMatchObject({ status: "error", attempts: 3 });
  });

  it("drops a late result from an old claim, and scores each session exactly once however often recovery runs", async () => {
    const sessionId = await submitted();
    // The runner is slow: while it works, the run is reclaimed (attempt 2).
    const slow: Runner = async () => {
      await ownerDb.update(codeRuns).set({ attempts: 2 }).where(eq(codeRuns.sessionId, sessionId));
      return { status: "passed", passCount: 1, failCount: 0, durationMs: 5, output: "ok" };
    };
    // Run until this session's run has been processed.
    for (let i = 0; i < 20 && (await runsOf(sessionId))[0]!.status === "queued"; i++) await processNextRun(appDb, slow, 10);
    expect((await runsOf(sessionId))[0]!.status).toBe("running"); // the late result was not written
    expect(await featuresOf(sessionId)).toHaveLength(0);

    // The new claim's runner also died and gave up; recovery scores the session, once, however often it runs.
    await ownerDb.update(codeRuns).set({ status: "error", finishedAt: new Date() }).where(eq(codeRuns.sessionId, sessionId));
    const later = new Date(Date.now() + 5 * 60_000);
    await Promise.all([recoverMissingScores(appDb, later), recoverMissingScores(appDb, later)]);
    await recoverMissingScores(appDb, later);
    expect(await featuresOf(sessionId)).toHaveLength(1);
    const flags = await ownerDb.select().from(integrityFlags).where(eq(integrityFlags.sessionId, sessionId));
    expect(new Set(flags.map((f) => f.rule)).size).toBe(flags.length);
    const runEvents = await ownerDb.select().from(telemetryEvents).where(eq(telemetryEvents.sessionId, sessionId));
    expect(runEvents.filter((e) => e.eventType === "RUN")).toHaveLength(0);
  });

  it("sends each outcome email once, even when the job runs twice at the same time", async () => {
    const sessionId = await submitted(b);
    await ownerDb.update(codeRuns).set({ status: "error", finishedAt: new Date() }).where(eq(codeRuns.sessionId, sessionId));
    const p = await recordPlacement(appDb, b.recruiter, sessionId, { startDate: "2027-01-04" }, new Date("2027-01-04T11:00:00Z"));
    const { candidateRef } = await getCandidateReport(appDb, b.recruiter, sessionId);
    const emails: OutcomeEmail[] = [];
    const deps = { mailer: async (e: OutcomeEmail) => void emails.push(e), baseUrl: "http://localhost:3000" };
    const day = new Date("2027-04-05T07:00:00Z");
    await Promise.all([sendDueOutcomePrompts(appDb, deps, day), sendDueOutcomePrompts(appDb, deps, day)]);
    await sendDueOutcomePrompts(appDb, deps, day);
    expect(emails.filter((e) => e.text.includes(candidateRef))).toHaveLength(1);
    expect(await ownerDb.select().from(outcomePrompts).where(eq(outcomePrompts.placementId, p.id))).toHaveLength(1);
  });
});

describe("erasure after a backup is restored", () => {
  it("keeps a keyed code (not the reference), re-applies the erasure after a restore, and deletes the code after the backup period", async () => {
    const a = await makeAgency();
    const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id);
    const { candidateRef } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const { id } = await requestErasure(appDb, a.admin, { candidateRef });
    await processErasureRequests(appDb);

    const [code] = await ownerDb.select().from(erasureRestoreCodes).where(eq(erasureRestoreCodes.requestId, id));
    expect(code!.code).toMatch(/^[0-9a-f]{64}$/);
    expect(code!.code).not.toContain(candidateRef.replaceAll("-", ""));
    const days = (code!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(39);
    expect(days).toBeLessThan(41);
    // The app cannot read the codes directly.
    await expect(appDb.select().from(erasureRestoreCodes)).rejects.toThrow();

    // Before the restore: export. The export holds the code, never the reference.
    const exported = (await exportRestoreCodes(appDb)).filter((c) => c.requestId === id);
    expect(exported).toHaveLength(1);
    expect(JSON.stringify(exported)).not.toContain(candidateRef);

    // "Restore" a backup taken before the erasure: the candidate's records are back and the request is gone.
    await ownerDb.delete(erasureRequests).where(eq(erasureRequests.id, id));
    const [session] = await ownerDb
      .insert(assessmentSessions)
      .values({ agencyId: a.agency.id, assessmentId, candidateRef, startedAt: new Date(), noticeVersion: NOTICE_VERSION, noticeAcknowledgedAt: new Date() })
      .returning();
    await ownerDb.insert(assessmentLinks).values({
      agencyId: a.agency.id,
      assessmentId,
      candidateRef,
      tokenHash: Buffer.from(crypto.randomUUID()),
      expiresAt: new Date(),
      createdBy: a.admin.id,
    });

    expect(await reapplyErasures(appDb, exported)).toBe(1);
    expect(await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, session!.sessionId))).toHaveLength(0);
    expect(await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.candidateRef, candidateRef))).toHaveLength(0);
    const [restored] = await ownerDb.select().from(erasureRequests).where(eq(erasureRequests.id, id));
    expect(restored).toMatchObject({ candidateRef: null, result: "erased" });
    const audit = await ownerDb.execute(sql`select 1 from audit_log where action = 'erasure.reapplied' and target_id = ${id}`);
    expect(audit.rows).toHaveLength(1);
    // Safe to run twice.
    expect(await reapplyErasures(appDb, exported)).toBe(0);

    // A little after the backup period, the code is deleted.
    await purgeExpiredData(appDb, new Date(Date.now() + 41 * 86_400_000), false);
    expect(await ownerDb.select().from(erasureRestoreCodes).where(eq(erasureRestoreCodes.requestId, id))).toHaveLength(0);
  });
});
