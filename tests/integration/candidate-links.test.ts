import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { agencies, assessmentLinks, assessments, assessmentSessions, workFiles } from "@/db/schema";
import { inviteCandidate } from "@/lib/assessments";
import { revokeCandidateLink, startCandidateSession, viewCandidateLink } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { appDb, asAgency, makeAgency, makeAssessment, ownerDb } from "../helpers/db";

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true };

describe("candidate links", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;
  let assessmentId: string;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
    assessmentId = (await makeAssessment(a.agency.id, a.admin.id)).assessmentId;
  });

  const invite = (opts: { ttlHours?: number; timingSignalsOff?: boolean } = {}, now?: Date) =>
    inviteCandidate(appDb, a.recruiter, { assessmentId, ...opts }, now);

  it("stores only a hash of the token, never the token itself", async () => {
    const { linkId, token } = await invite();
    const [row] = await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.id, linkId));
    expect(row?.tokenHash).toHaveLength(32);
    const dump = JSON.stringify(row, (_k, v) => (Buffer.isBuffer(v) ? v.toString("base64url") : v));
    expect(dump).not.toContain(token);
  });

  it("shows the notice with the agency's details, and starts nothing by viewing", async () => {
    const { token, linkId } = await invite();
    const view = await viewCandidateLink(appDb, token, null);
    expect(view.state).toBe("ready");
    if (view.state !== "ready") return;
    expect(view.notice.agencyName).toBe(a.agency.name);
    expect(view.notice.privacyContactEmail).toMatch(/^privacy-/);
    expect(view.notice.workRetentionDays).toBe(90);
    const [row] = await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.id, linkId));
    expect(row?.startedAt).toBeNull();
  });

  it("will not start until the candidate confirms reading the notice", async () => {
    const { token } = await invite();
    await expect(startCandidateSession(appDb, token, { ...START, acknowledged: false })).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  it("asks the candidate to re-read the notice if its version changed", async () => {
    const { token } = await invite();
    expect(await startCandidateSession(appDb, token, { ...START, noticeVersion: "old" })).toEqual({
      status: "notice_changed",
    });
  });

  it("starting sets the deadline from the time limit and writes the starter files", async () => {
    const task = await makeAssessment(a.agency.id, a.admin.id, { timeLimitMinutes: 45, starterCode: "STARTER", starterTests: "TESTS" });
    const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId: task.assessmentId });
    const now = new Date("2026-03-01T10:00:00Z");
    const started = await startCandidateSession(appDb, token, START, now);
    if (started.status !== "started") throw new Error("expected started");
    const [s] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, started.sessionId));
    expect(s?.deadlineAt?.toISOString()).toBe("2026-03-01T10:45:00.000Z");
    const files = await ownerDb.select().from(workFiles).where(eq(workFiles.sessionId, started.sessionId));
    expect(Object.fromEntries(files.map((f) => [f.file, f.content]))).toEqual({ solution: "STARTER", tests: "TESTS", notes: "" });
  });

  it("records the notice version and acknowledgement on the session", async () => {
    const { token } = await invite();
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    const [s] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, started.sessionId));
    expect(s).toMatchObject({ noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });
    expect(s?.noticeAcknowledgedAt).toBeInstanceOf(Date);
  });

  it("starts once, then resumes only in the browser holding the resume secret", async () => {
    const { token } = await invite();
    const first = await startCandidateSession(appDb, token, START);
    if (first.status !== "started") throw new Error("expected started");

    expect(await startCandidateSession(appDb, token, START)).toEqual({ status: "already_started" });
    expect((await viewCandidateLink(appDb, token, null)).state).toBe("already_started");
    expect((await viewCandidateLink(appDb, token, "wrong-secret-wrong-secret")).state).toBe("already_started");

    const resumed = await viewCandidateLink(appDb, token, first.resumeSecret);
    expect(resumed.state).toBe("in_progress");
    if (resumed.state === "in_progress") expect(resumed.task.sessionId).toBe(first.sessionId);
  });

  it("creates exactly one session when started twice at the same moment", async () => {
    const { token } = await invite();
    const results = await Promise.all([startCandidateSession(appDb, token, START), startCandidateSession(appDb, token, START)]);
    expect(results.map((r) => r.status).sort()).toEqual(["already_started", "started"]);
  });

  it("will not start after expiry, but a started session resumes after it", async () => {
    const created = new Date("2026-01-01T09:00:00Z");
    const expired = await invite({ ttlHours: 1 }, created);
    expect(await startCandidateSession(appDb, expired.token, START, new Date("2026-01-01T10:00:01Z"))).toEqual({
      status: "expired",
    });
    expect((await viewCandidateLink(appDb, expired.token, null, new Date("2026-01-01T10:00:01Z"))).state).toBe("expired");

    const other = await invite({ ttlHours: 1 }, created);
    const started = await startCandidateSession(appDb, other.token, START, new Date("2026-01-01T09:59:00Z"));
    if (started.status !== "started") throw new Error("expected started");
    expect((await viewCandidateLink(appDb, other.token, started.resumeSecret, new Date("2026-01-01T10:10:00Z"))).state).toBe(
      "in_progress",
    );
  });

  it("timing signals are off if either the recruiter or the candidate switched them off", async () => {
    const preset = await invite({ timingSignalsOff: true });
    const view = await viewCandidateLink(appDb, preset.token, null);
    expect(view.state === "ready" && view.timingSignalsPreset).toBe(false);
    // The candidate cannot switch them back on.
    const s1 = await startCandidateSession(appDb, preset.token, { ...START, timingSignalsEnabled: true });
    const candidateChoice = await invite();
    const s2 = await startCandidateSession(appDb, candidateChoice.token, { ...START, timingSignalsEnabled: false });
    for (const s of [s1, s2]) {
      if (s.status !== "started") throw new Error("expected started");
      const [row] = await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, s.sessionId));
      expect(row?.timingSignalsEnabled).toBe(false);
    }
  });

  it("reports a finished session as completed", async () => {
    const { token } = await invite();
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    await ownerDb.update(assessmentSessions).set({ endedAt: new Date(), endReason: "submitted" }).where(eq(assessmentSessions.sessionId, started.sessionId));
    expect((await viewCandidateLink(appDb, token, started.resumeSecret)).state).toBe("completed");
  });

  it("refuses a revoked link", async () => {
    const { linkId, token } = await invite();
    await revokeCandidateLink(appDb, a.recruiter, linkId);
    expect((await viewCandidateLink(appDb, token, null)).state).toBe("revoked");
    expect(await startCandidateSession(appDb, token, START)).toEqual({ status: "revoked" });
  });

  it("refuses to start on a closed assessment", async () => {
    const other = await makeAssessment(a.agency.id, a.admin.id);
    const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId: other.assessmentId });
    await ownerDb.update(assessments).set({ closedAt: new Date() }).where(eq(assessments.id, other.assessmentId));
    expect((await viewCandidateLink(appDb, token, null)).state).toBe("closed");
    expect(await startCandidateSession(appDb, token, START)).toEqual({ status: "closed" });
  });

  it("is unavailable if the agency has no privacy contact", async () => {
    const c = await makeAgency();
    const { assessmentId: cAssessment } = await makeAssessment(c.agency.id, c.admin.id);
    const { token } = await inviteCandidate(appDb, c.recruiter, { assessmentId: cAssessment });
    await ownerDb.update(agencies).set({ privacyContactEmail: null }).where(eq(agencies.id, c.agency.id));
    expect((await viewCandidateLink(appDb, token, null)).state).toBe("unavailable");
  });

  it("refuses unknown and malformed tokens", async () => {
    expect((await viewCandidateLink(appDb, "a".repeat(43), null)).state).toBe("invalid");
    expect((await viewCandidateLink(appDb, "short", null)).state).toBe("invalid");
    expect((await viewCandidateLink(appDb, "x".repeat(30) + "'; drop table users; --", null)).state).toBe("invalid");
    expect(await startCandidateSession(appDb, "a".repeat(43), START)).toEqual({ status: "invalid" });
  });

  it("another agency cannot revoke the link", async () => {
    const { linkId } = await invite();
    await expect(revokeCandidateLink(appDb, b.admin, linkId)).rejects.toMatchObject({ kind: "not_found" });
  });

  it("records creation, start and resume in the agency's audit log", async () => {
    const { linkId, token } = await invite();
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    await viewCandidateLink(appDb, token, started.resumeSecret);
    const rows = await asAgency<{ action: string; actor_role: string }>(
      a.agency.id,
      sql`select action, actor_role from audit_log
          where target_id in (${linkId}, ${started.sessionId}) order by id`,
    );
    expect(rows).toEqual([
      { action: "candidate_link.created", actor_role: "recruiter" },
      { action: "candidate_link.started", actor_role: "candidate" },
      { action: "candidate_link.resumed", actor_role: "candidate" },
    ]);
  });
});
