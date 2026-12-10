import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withAgency } from "@/db/agency-scope";
import { assessmentSessions, assistantMessages, codeRuns, sessionFeatures, telemetryEvents, workFiles } from "@/db/schema";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession, viewCandidateLink } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import {
  askAssistant,
  getRun,
  loadWorkspace,
  MAX_EVENTS_PER_SESSION,
  recordAssistantInsert,
  recordTelemetry,
  requestRun,
  saveWork,
  submitSession,
} from "@/lib/candidate-session";
import { finalizeExpiredSessions, processNextRun, purgeExpiredData, type Runner } from "@/jobs/handlers";
import { runInSandbox } from "@/lib/sandbox/runner";
import { appDb, asAgency, expectDbError, makeAgency, makeAssessment, ownerDb, type TaskOptions } from "../helpers/db";

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION };
const HIDDEN = "import unittest\nimport solution\n\nclass H(unittest.TestCase):\n    def test_x(self):\n        self.assertEqual(solution.X, 1)\n";

/** A fake sandbox, so these tests do not depend on Docker (sandbox.test.ts covers the real one). */
const fakeRunner: Runner = async () => ({ status: "failed", passCount: 2, failCount: 1, durationMs: 123, output: "fake" });

describe("candidate session", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
  });

  /** Starts a fresh session and returns the token and resume secret. */
  async function start(task: TaskOptions = {}, timingSignalsEnabled = true, now?: Date) {
    const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id, { hiddenTests: HIDDEN, ...task });
    const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, { ...START, timingSignalsEnabled }, now);
    if (started.status !== "started") throw new Error("expected started");
    return { token, secret: started.resumeSecret, sessionId: started.sessionId };
  }

  /** Drains the run queue with the fake runner. Other files' queued runs may be drained too. */
  async function drainRuns(runner: Runner = fakeRunner) {
    while (await processNextRun(appDb, runner)) {
      /* keep going */
    }
  }

  const eventsFor = (sessionId: string) => ownerDb.select().from(telemetryEvents).where(eq(telemetryEvents.sessionId, sessionId));

  describe("access", () => {
    it("refuses requests without the resume secret, or with the wrong one", async () => {
      const { token } = await start();
      expect(await saveWork(appDb, token, null, { solution: "", tests: "" })).toEqual({ ok: false, reason: "unauthorized" });
      expect(await saveWork(appDb, token, "x".repeat(43), { solution: "", tests: "" })).toEqual({ ok: false, reason: "unauthorized" });
    });

    it("never sends hidden tests to the candidate", async () => {
      const { token, secret } = await start();
      const ws = await loadWorkspace(appDb, token, secret);
      expect(JSON.stringify(ws)).not.toContain("class H(");
    });
  });

  describe("autosave", () => {
    it("saves the latest files and caps their size", async () => {
      const { token, secret, sessionId } = await start();
      await saveWork(appDb, token, secret, { solution: "v1", tests: "t1" });
      await saveWork(appDb, token, secret, { solution: "v2", tests: "t2" });
      const files = await ownerDb.select().from(workFiles).where(eq(workFiles.sessionId, sessionId));
      expect(Object.fromEntries(files.map((f) => [f.file, f.content]))).toEqual({ solution: "v2", tests: "t2", notes: "" });
      await expect(saveWork(appDb, token, secret, { solution: "x".repeat(50_001), tests: "" })).rejects.toMatchObject({ kind: "invalid" });
    });
  });

  describe("browser telemetry", () => {
    const key = (t: number) => ({ type: "KEY", t, cat: "letter", dwellMs: 80, flightMs: 120, area: "editor" });

    it("stores timing and counts", async () => {
      const { token, secret, sessionId } = await start();
      const t = Date.now();
      const res = await recordTelemetry(appDb, token, secret, {
        events: [key(t), { type: "PASTE", t, size: 42, area: "editor" }, { type: "FOCUS", t, state: "hidden" }],
      });
      expect(res).toEqual({ ok: true, value: { accepted: 3 } });
      const rows = await eventsFor(sessionId);
      expect(rows.map((r) => r.eventType).sort()).toEqual(["FOCUS", "KEY", "PASTE"]);
      expect(rows.find((r) => r.eventType === "PASTE")?.payloadSize).toBe(42);
      expect(rows.find((r) => r.eventType === "FOCUS")?.focusState).toBe("hidden");
    });

    it("rejects any event carrying a key value or other extra field", async () => {
      const { token, secret } = await start();
      await expect(
        recordTelemetry(appDb, token, secret, { events: [{ ...key(Date.now()), key: "a" }] }),
      ).rejects.toMatchObject({ kind: "invalid" });
      await expect(
        recordTelemetry(appDb, token, secret, { events: [{ type: "PASTE", t: Date.now(), size: 3, area: "editor", text: "abc" }] }),
      ).rejects.toMatchObject({ kind: "invalid" });
    });

    it("does not accept RUN, TEST_RESULT or ASSISTANT events from the browser", async () => {
      const { token, secret } = await start();
      await expect(
        recordTelemetry(appDb, token, secret, { events: [{ type: "RUN", t: Date.now(), status: "passed" }] }),
      ).rejects.toMatchObject({ kind: "invalid" });
    });

    it("stores nothing when timing signals are switched off", async () => {
      const { token, secret, sessionId } = await start({}, false);
      const res = await recordTelemetry(appDb, token, secret, { events: [key(Date.now())] });
      expect(res).toEqual({ ok: true, value: { accepted: 0 } });
      expect(await eventsFor(sessionId)).toHaveLength(0);
    });

    it("drops events timed outside the session", async () => {
      const { token, secret } = await start();
      const res = await recordTelemetry(appDb, token, secret, {
        events: [key(Date.now() - 24 * 3600_000), key(Date.now() + 3600_000), key(Date.now())],
      });
      expect(res).toEqual({ ok: true, value: { accepted: 1 } });
    });

    it("caps events per session and per batch", async () => {
      const { token, secret, sessionId } = await start();
      await ownerDb.execute(sql`
        insert into telemetry_events (session_id, agency_id, event_time, event_type, focus_state)
        select ${sessionId}, ${a.agency.id}, now(), 'FOCUS', 'visible'
        from generate_series(1, ${MAX_EVENTS_PER_SESSION - 1})`);
      const res = await recordTelemetry(appDb, token, secret, { events: [key(Date.now()), key(Date.now())] });
      expect(res).toEqual({ ok: true, value: { accepted: 1 } });
      await expect(
        recordTelemetry(appDb, token, secret, { events: Array.from({ length: 501 }, () => key(Date.now())) }),
      ).rejects.toMatchObject({ kind: "invalid" });
    });
  });

  describe("test runs", () => {
    it("a candidate cannot see the hidden-test submission run", async () => {
      const { token, secret, sessionId } = await start();
      // Queued directly so the session stays open while we look it up.
      const [run] = await ownerDb
        .insert(codeRuns)
        .values({ sessionId, agencyId: a.agency.id, kind: "submission", solution: "", tests: HIDDEN })
        .returning();
      expect(await getRun(appDb, token, secret, run!.id)).toEqual({ ok: true, value: null });
      await drainRuns();
    });

    it("queues a run, the worker records the result and writes RUN and TEST_RESULT telemetry", async () => {
      const { token, secret, sessionId } = await start();
      const queued = await requestRun(appDb, token, secret, { solution: "S", tests: "T" });
      if (!queued.ok) throw new Error("expected ok");
      await drainRuns();

      const run = await getRun(appDb, token, secret, queued.value.runId);
      expect(run).toMatchObject({ ok: true, value: { status: "failed", passCount: 2, failCount: 1, output: "fake" } });
      const events = await eventsFor(sessionId);
      expect(events.find((e) => e.eventType === "RUN")).toMatchObject({ runStatus: "failed", durationMs: 123 });
      expect(events.find((e) => e.eventType === "TEST_RESULT")).toMatchObject({ passCount: 2, failCount: 1 });
    });

    it("allows one run at a time", async () => {
      const { token, secret } = await start();
      await requestRun(appDb, token, secret, { solution: "", tests: "" });
      await expect(requestRun(appDb, token, secret, { solution: "", tests: "" })).rejects.toThrow(/already in progress/);
      await drainRuns();
    });

    it("keeps a snapshot of the code that ran; the app cannot change it", async () => {
      const { token, secret } = await start();
      const queued = await requestRun(appDb, token, secret, { solution: "ORIGINAL", tests: "" });
      if (!queued.ok) throw new Error("expected ok");
      await saveWork(appDb, token, secret, { solution: "EDITED", tests: "" });
      const [run] = await ownerDb.select().from(codeRuns).where(eq(codeRuns.id, queued.value.runId));
      expect(run?.solution).toBe("ORIGINAL");
      await expectDbError(
        withAgency(appDb, a.agency.id, (tx) => tx.update(codeRuns).set({ solution: "X" }).where(eq(codeRuns.id, queued.value.runId))),
        /permission denied/,
      );
      await drainRuns();
    });

    it("a crashed sandbox becomes an error result, not a stuck run", async () => {
      const { token, secret } = await start();
      const queued = await requestRun(appDb, token, secret, { solution: "", tests: "" });
      if (!queued.ok) throw new Error("expected ok");
      await drainRuns(async () => {
        throw new Error("docker missing");
      });
      expect(await getRun(appDb, token, secret, queued.value.runId)).toMatchObject({ value: { status: "error" } });
    });
  });

  describe("assistant", () => {
    it("stores the conversation as work, and only lengths in telemetry", async () => {
      const { token, secret, sessionId } = await start();
      const res = await askAssistant(appDb, token, secret, { message: "How do I round?" });
      if (!res.ok) throw new Error("expected ok");
      expect(res.value.reply).toContain("[Placeholder assistant]");

      const msgs = await ownerDb.select().from(assistantMessages).where(eq(assistantMessages.sessionId, sessionId));
      expect(msgs.map((m) => m.sender).sort()).toEqual(["assistant", "candidate"]);
      const events = (await eventsFor(sessionId)).filter((e) => e.eventType === "ASSISTANT");
      expect(events.find((e) => e.assistantAction === "prompt")?.payloadSize).toBe("How do I round?".length);
      expect(events.find((e) => e.assistantAction === "reply")?.payloadSize).toBe(res.value.reply.length);

      await recordAssistantInsert(appDb, token, secret, { length: 57 });
      const inserted = (await eventsFor(sessionId)).find((e) => e.assistantAction === "insert");
      expect(inserted?.payloadSize).toBe(57);
    });

    it("is refused when the task has no assistant", async () => {
      const { token, secret } = await start({ assistantEnabled: false });
      await expect(askAssistant(appDb, token, secret, { message: "hi" })).rejects.toMatchObject({ kind: "invalid" });
    });

    it("the app cannot edit or delete the conversation or telemetry", async () => {
      await expectDbError(
        withAgency(appDb, a.agency.id, (tx) => tx.execute(sql`update assistant_messages set content = 'x'`)),
        /permission denied/,
      );
      await expectDbError(withAgency(appDb, a.agency.id, (tx) => tx.execute(sql`delete from telemetry_events`)), /permission denied/);
    });
  });

  describe("ending a session", () => {
    it("submitting saves the work, ends the session and queues the hidden tests", async () => {
      const { token, secret, sessionId } = await start();
      await submitSession(appDb, token, secret, { solution: "X = 1\n", tests: "" });

      const [s] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, sessionId));
      expect(s?.endReason).toBe("submitted");
      const [run] = await ownerDb
        .select()
        .from(codeRuns)
        .where(and(eq(codeRuns.sessionId, sessionId), eq(codeRuns.kind, "submission")));
      expect(run).toMatchObject({ solution: "X = 1\n", tests: HIDDEN, status: "queued" });
      expect(await saveWork(appDb, token, secret, { solution: "", tests: "" })).toEqual({ ok: false, reason: "ended" });
      expect((await viewCandidateLink(appDb, token, secret)).state).toBe("completed");
      await drainRuns();
    });

    it("the submission run executes the hidden tests in the real sandbox", { timeout: 120_000 }, async () => {
      const { token, secret, sessionId } = await start();
      await submitSession(appDb, token, secret, { solution: "X = 1\n", tests: "" });
      await drainRuns((input) => runInSandbox(input));
      const [run] = await ownerDb
        .select()
        .from(codeRuns)
        .where(and(eq(codeRuns.sessionId, sessionId), eq(codeRuns.kind, "submission")));
      expect(run).toMatchObject({ status: "passed", passCount: 1, failCount: 0 });
      // Submission results are not shown to the candidate and are not candidate telemetry.
      expect((await eventsFor(sessionId)).filter((e) => e.eventType === "RUN")).toHaveLength(0);
      // The session has ended, so the candidate cannot poll any run.
      expect(await getRun(appDb, token, secret, run!.id)).toEqual({ ok: false, reason: "ended" });
    });

    it("work arriving after the deadline plus grace is refused, and the session ends as time expired", async () => {
      const startAt = new Date("2026-04-01T10:00:00Z");
      const { token, secret, sessionId } = await start({ timeLimitMinutes: 30 }, true, startAt);
      // 20 seconds after the deadline: inside the grace, accepted.
      const late = await saveWork(appDb, token, secret, { solution: "late", tests: "" }, new Date("2026-04-01T10:30:20Z"));
      expect(late.ok).toBe(true);
      // 2 minutes after: refused, and the session is ended at the deadline.
      const tooLate = await saveWork(appDb, token, secret, { solution: "too late", tests: "" }, new Date("2026-04-01T10:32:00Z"));
      expect(tooLate).toEqual({ ok: false, reason: "ended" });
      const [s] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, sessionId));
      expect(s).toMatchObject({ endReason: "time_expired", endedAt: new Date("2026-04-01T10:30:00Z") });
      const files = await ownerDb.select().from(workFiles).where(eq(workFiles.sessionId, sessionId));
      expect(files.find((f) => f.file === "solution")?.content).toBe("late");
      await drainRuns();
    });

    it("a submit just after the deadline is recorded as ending at the deadline", async () => {
      const startAt = new Date("2026-04-02T10:00:00Z");
      const { token, secret, sessionId } = await start({ timeLimitMinutes: 30 }, true, startAt);
      await submitSession(appDb, token, secret, { solution: "", tests: "" }, new Date("2026-04-02T10:30:10Z"));
      const [s] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, sessionId));
      expect(s?.endedAt).toEqual(new Date("2026-04-02T10:30:00Z"));
      await drainRuns();
    });

    it("the worker's sweep ends abandoned sessions and queues their submission", async () => {
      const { sessionId } = await start({ timeLimitMinutes: 30 }, true, new Date("2026-04-03T10:00:00Z"));
      const ended = await finalizeExpiredSessions(appDb, new Date("2026-04-03T10:31:00Z"));
      expect(ended).toBeGreaterThanOrEqual(1);
      const [s] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, sessionId));
      expect(s?.endReason).toBe("time_expired");
      const audit = await asAgency(a.agency.id, sql`select 1 from audit_log where action = 'session.time_expired' and target_id = ${sessionId}`);
      expect(audit).toHaveLength(1);
      const runs = await ownerDb.select().from(codeRuns).where(and(eq(codeRuns.sessionId, sessionId), eq(codeRuns.kind, "submission")));
      expect(runs).toHaveLength(1);
      await drainRuns();
    });
  });

  describe("retention", () => {
    it("deletes telemetry 90 days after the end, and work (including notes) after the agency's setting, and audits it", async () => {
      const c = await makeAgency();
      const { assessmentId } = await makeAssessment(c.agency.id, c.admin.id);
      const { token } = await inviteCandidate(appDb, c.recruiter, { assessmentId });
      const started = await startCandidateSession(appDb, token, { ...START, timingSignalsEnabled: true }, new Date("2026-01-01T10:00:00Z"));
      if (started.status !== "started") throw new Error("expected started");
      const { sessionId, resumeSecret } = started;
      await recordTelemetry(appDb, token, resumeSecret, { events: [{ type: "FOCUS", t: Date.parse("2026-01-01T10:05:00Z"), state: "hidden" }] }, new Date("2026-01-01T10:05:00Z"));
      await askAssistant(appDb, token, resumeSecret, { message: "hi" }, undefined, new Date("2026-01-01T10:06:00Z"));
      await submitSession(appDb, token, resumeSecret, { solution: "s", tests: "t", notes: "n" }, new Date("2026-01-01T10:10:00Z"));
      // The agency keeps work for 30 days.
      await ownerDb.execute(sql`update agencies set work_retention_days = 30 where id = ${c.agency.id}`);

      const count = async () => ({
        telemetry: (await eventsFor(sessionId)).length,
        work: (await ownerDb.select().from(workFiles).where(eq(workFiles.sessionId, sessionId))).length,
        messages: (await ownerDb.select().from(assistantMessages).where(eq(assistantMessages.sessionId, sessionId))).length,
      });

      // Day 29: nothing deleted.
      await purgeExpiredData(appDb, new Date("2026-01-30T10:00:00Z"));
      expect(await count()).toEqual({ telemetry: 3, work: 3, messages: 2 });
      // Day 31: work deleted, telemetry kept.
      await purgeExpiredData(appDb, new Date("2026-02-01T10:11:00Z"));
      expect(await count()).toEqual({ telemetry: 3, work: 0, messages: 0 });
      // Day 91: telemetry deleted too.
      await purgeExpiredData(appDb, new Date("2026-04-02T10:11:00Z"));
      expect(await count()).toEqual({ telemetry: 0, work: 0, messages: 0 });
      // Session features and scores are kept for the life of the agency record.
      expect(await ownerDb.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, sessionId))).toHaveLength(1);

      const audit = await asAgency<{ metadata: Record<string, number> }>(
        c.agency.id,
        sql`select metadata from audit_log where action = 'retention.purged' order by id`,
      );
      expect(audit.map((r) => r.metadata)).toEqual([
        { telemetryDeleted: 0, workDeleted: 5, placementsDeleted: 0, auditDeleted: 0, erasureRequestsDeleted: 0, erasureRestoreCodesDeleted: 0, rateLimitsDeleted: 0, linksDeleted: 0, sessionsDeleted: 0 },
        { telemetryDeleted: 3, workDeleted: 0, placementsDeleted: 0, auditDeleted: 0, erasureRequestsDeleted: 0, erasureRestoreCodesDeleted: 0, rateLimitsDeleted: 0, linksDeleted: 0, sessionsDeleted: 0 },
      ]);
    });
  });
});
