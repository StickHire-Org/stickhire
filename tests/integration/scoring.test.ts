import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { flagReviews, integrityFlags, rubricMarks, sessionFeatures } from "@/db/schema";
import { processNextRun, type Runner } from "@/jobs/handlers";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { recordTelemetry, submitSession } from "@/lib/candidate-session";
import { getCandidateReport, getRoleReport, listReviewQueue, markCriterion, reviewFlag } from "@/lib/reports";
import { appDb, asAgency, expectDbError, makeAgency, makeAssessment, makeUser, ownerDb, type TaskOptions } from "../helpers/db";

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION };
const HIDDEN = "import unittest\n\nclass H(unittest.TestCase):\n    def test_x(self):\n        pass\n";
const RUBRIC = [
  { name: "Correctness", description: "", weight: 50, scoredBy: "hidden_tests" as const },
  { name: "Testing", description: "", weight: 30, scoredBy: "recruiter" as const },
  { name: "Explanation", description: "", weight: 20, scoredBy: "recruiter" as const },
];

/** A fake sandbox: 3 of 4 hidden tests pass. */
const fakeRunner: Runner = async () => ({ status: "failed", passCount: 3, failCount: 1, durationMs: 10, output: "" });

async function drainRuns() {
  while (await processNextRun(appDb, fakeRunner)) {
    /* keep going */
  }
}

describe("scoring and integrity", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
  });

  /** Runs a whole session: start, optional telemetry, submit with notes, hidden tests. */
  async function finishedSession(opts: { task?: TaskOptions; timing?: boolean; pasted?: number } = {}) {
    const { assessmentId, roleId } = await makeAssessment(a.agency.id, a.admin.id, { hiddenTests: HIDDEN, rubric: RUBRIC, ...opts.task });
    const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, { ...START, timingSignalsEnabled: opts.timing ?? true });
    if (started.status !== "started") throw new Error("expected started");
    const t = Date.now();
    if (opts.pasted) {
      await recordTelemetry(appDb, token, started.resumeSecret, {
        events: [
          { type: "PASTE", t, size: opts.pasted, area: "editor" },
          { type: "KEY", t, cat: "letter", dwellMs: 80, flightMs: null, area: "editor" },
        ],
      });
    }
    await submitSession(appDb, token, started.resumeSecret, { solution: "X = 1\n", tests: "", notes: "Fixed the discount." });
    await drainRuns();
    return { sessionId: started.sessionId, roleId };
  }

  it("works out features once the hidden tests finish, and shows the work score as incomplete with no total", async () => {
    const { sessionId } = await finishedSession();
    const [stored] = await ownerDb.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, sessionId));
    expect(stored?.rulesVersion).toBe("rules-1");

    const report = await getCandidateReport(appDb, a.recruiter, sessionId);
    expect(report.work).toMatchObject({ status: "incomplete", partial: 38, partialOf: 50 });
    expect(report.work).not.toHaveProperty("total");
    expect(report.files?.notes).toBe("Fixed the discount.");
  });

  it("completes the work score once a recruiter marks, keeping every mark", async () => {
    const { sessionId } = await finishedSession();
    await markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 1, mark: 2 });
    await markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 1, mark: 4 });
    await markCriterion(appDb, a.admin, sessionId, { criterionIndex: 2, mark: 2 });

    const report = await getCandidateReport(appDb, a.recruiter, sessionId);
    // 0.75 * 50 + 1 * 30 + 0.5 * 20
    expect(report.work).toMatchObject({ status: "complete", total: 78 });
    expect(report.marks.map((m) => m.mark)).toEqual([2, 4, 2]);
  });

  it("refuses a mark for a criterion the hidden tests mark, or out of range", async () => {
    const { sessionId } = await finishedSession();
    await expect(markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 0, mark: 4 })).rejects.toThrow(/hidden tests/);
    await expect(markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 1, mark: 5 })).rejects.toMatchObject({ kind: "invalid" });
    await expect(markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 7, mark: 1 })).rejects.toMatchObject({ kind: "invalid" });
  });

  it("works out features straight away when the task has no hidden tests, and a recruiter marks every criterion", async () => {
    const { sessionId } = await finishedSession({ task: { hiddenTests: "", rubric: RUBRIC.map((c) => ({ ...c, scoredBy: "recruiter" as const })) } });
    const report = await getCandidateReport(appDb, a.recruiter, sessionId);
    expect(report.features?.hiddenTests).toEqual({ status: "none" });
    expect(report.work.criteria.every((c) => c.needsRecruiter)).toBe(true);
  });

  it("raises a flag that never changes the score, and records decisions without overwriting them", async () => {
    const { sessionId } = await finishedSession({ pasted: 500 });
    const before = await getCandidateReport(appDb, a.recruiter, sessionId);
    expect(before.flags.map((f) => f.rule)).toEqual(["paste_ratio"]);
    const flagId = before.flags[0]!.id;

    const queue = await listReviewQueue(appDb, a.recruiter);
    expect(queue.find((q) => q.flagId === flagId)?.decision).toBeNull();

    await reviewFlag(appDb, a.recruiter, flagId, { decision: "follow_up", note: "Ask about their notes." });
    await reviewFlag(appDb, a.admin, flagId, { decision: "no_concern" });
    const after = await getCandidateReport(appDb, a.recruiter, sessionId);
    expect(after.flags[0]!.reviews.map((r) => r.decision)).toEqual(["no_concern", "follow_up"]);
    expect(after.work).toEqual(before.work);
  });

  it("records no timing measures and no flags when timing signals are off", async () => {
    const { sessionId } = await finishedSession({ timing: false, pasted: 5000 });
    const report = await getCandidateReport(appDb, a.recruiter, sessionId);
    expect(report.timingSignalsEnabled).toBe(false);
    expect(report.features?.timing).toBeNull();
    expect(report.flags).toEqual([]);
  });

  it("lists finished sessions on the role report", async () => {
    const { sessionId, roleId } = await finishedSession();
    const report = await getRoleReport(appDb, a.recruiter, roleId);
    expect(report.rows.map((r) => r.sessionId)).toEqual([sessionId]);
    expect(report.rows[0]!.work.status).toBe("incomplete");
  });

  it("records every report view, mark and decision in the audit log", async () => {
    const { sessionId, roleId } = await finishedSession({ pasted: 500 });
    const r = await getCandidateReport(appDb, a.admin, sessionId);
    await getRoleReport(appDb, a.admin, roleId);
    await markCriterion(appDb, a.admin, sessionId, { criterionIndex: 1, mark: 3 });
    await reviewFlag(appDb, a.admin, r.flags[0]!.id, { decision: "no_concern" });
    const rows = await asAgency<{ action: string }>(
      a.agency.id,
      sql`select action from audit_log where actor_user_id = ${a.admin.id} and action in ('candidate_report.viewed', 'role_report.viewed', 'rubric.marked', 'flag.reviewed') order by id`,
    );
    expect(rows.slice(-4).map((x) => x.action)).toEqual(["candidate_report.viewed", "role_report.viewed", "rubric.marked", "flag.reviewed"]);
  });

  it("keeps reports, marks and flags inside the agency", async () => {
    const { sessionId, roleId } = await finishedSession({ pasted: 500 });
    await expect(getCandidateReport(appDb, b.recruiter, sessionId)).rejects.toMatchObject({ kind: "not_found" });
    await expect(getRoleReport(appDb, b.recruiter, roleId)).rejects.toMatchObject({ kind: "not_found" });
    await expect(markCriterion(appDb, b.recruiter, sessionId, { criterionIndex: 1, mark: 1 })).rejects.toMatchObject({ kind: "not_found" });
    const [flag] = await ownerDb.select().from(integrityFlags).where(eq(integrityFlags.sessionId, sessionId));
    await expect(reviewFlag(appDb, b.recruiter, flag!.id, { decision: "no_concern" })).rejects.toMatchObject({ kind: "not_found" });
    expect(await asAgency(b.agency.id, sql`select * from integrity_flags where session_id = ${sessionId}`)).toEqual([]);
  });

  it("does not let StickHire staff or anyone without permission read reports", async () => {
    const { sessionId } = await finishedSession();
    const staff = await makeUser(null, "stickhire_staff");
    await expect(getCandidateReport(appDb, staff, sessionId)).rejects.toMatchObject({ kind: "forbidden" });
  });

  it("does not let the app edit or delete features, flags, marks or decisions", async () => {
    const { sessionId } = await finishedSession({ pasted: 500 });
    await markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 1, mark: 3 });
    const [flag] = await ownerDb.select().from(integrityFlags).where(eq(integrityFlags.sessionId, sessionId));
    await reviewFlag(appDb, a.recruiter, flag!.id, { decision: "no_concern" });
    for (const table of ["session_features", "integrity_flags", "rubric_marks"]) {
      await expectDbError(asAgency(a.agency.id, sql`delete from ${sql.identifier(table)} where session_id = ${sessionId}`), /permission denied/);
    }
    await expectDbError(asAgency(a.agency.id, sql`update rubric_marks set mark = 0 where session_id = ${sessionId}`), /permission denied/);
    await expectDbError(asAgency(a.agency.id, sql`update flag_reviews set decision = 'follow_up' where flag_id = ${flag!.id}`), /permission denied/);
    await expectDbError(asAgency(a.agency.id, sql`delete from flag_reviews where flag_id = ${flag!.id}`), /permission denied/);
    expect(await ownerDb.select().from(rubricMarks).where(eq(rubricMarks.sessionId, sessionId))).toHaveLength(1);
    expect(await ownerDb.select().from(flagReviews).where(eq(flagReviews.flagId, flag!.id))).toHaveLength(1);
  });
});
