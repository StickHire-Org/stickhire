import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  agencies,
  assessmentLinks,
  assessmentSessions,
  auditLog,
  codeRuns,
  erasureRequests,
  integrityFlags,
  outcomePrompts,
  placementOutcomes,
  placements,
  sessionFeatures,
  telemetryEvents,
} from "@/db/schema";
import { purgeExpiredData } from "@/jobs/handlers";
import { updateAgencySettings } from "@/lib/agency-settings";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { submitSession } from "@/lib/candidate-session";
import { erasureOverview, listErasureRequests, processErasureRequests, requestErasure } from "@/lib/erasure";
import { addDays, londonToday } from "@/lib/london";
import { correctStartDate, recordOutcome, recordPlacement } from "@/lib/outcomes";
import { getCandidateReport, markCriterion, reviewFlag } from "@/lib/reports";
import { appDb, asAgency, expectDbError, makeAgency, makeAssessment, makeUser, ownerDb } from "../helpers/db";

/** Erasure and retention (ADR 010). Synthetic data only. */

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true };
const noon = (date: string) => new Date(`${date}T11:00:00Z`);

/** Every table in the public schema, as the owner sees it. */
async function publicTables() {
  const res = await ownerDb.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  return res.rows.map((r) => r.name);
}

/** The tables (if any) where a value appears anywhere in a row. */
async function tablesContaining(value: string): Promise<string[]> {
  const found: string[] = [];
  for (const t of await publicTables()) {
    const hit = await ownerDb.execute(sql`select 1 from ${sql.identifier(t)} x where x::text like ${`%${value}%`} limit 1`);
    if (hit.rows.length) found.push(t);
  }
  return found;
}

describe("erasure", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
  });

  /** A candidate with every kind of record StickHire keeps about them. */
  async function fullCandidate() {
    const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id);
    const { token, linkId, candidateRef } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    const sessionId = started.sessionId;
    await submitSession(appDb, token, started.resumeSecret, { solution: "print(1)", tests: "", notes: "Synthetic notes." });
    await ownerDb.insert(telemetryEvents).values({ sessionId, agencyId: a.agency.id, eventTime: new Date(), eventType: "FOCUS", focusState: "hidden" });
    await ownerDb.insert(codeRuns).values({ sessionId, agencyId: a.agency.id, kind: "candidate", status: "passed", solution: "print(1)", tests: "" });
    await ownerDb.insert(sessionFeatures).values({ sessionId, agencyId: a.agency.id, rulesVersion: "rules-1", features: {} }).onConflictDoNothing();
    const [flag] = await ownerDb
      .insert(integrityFlags)
      .values({ sessionId, agencyId: a.agency.id, rule: "paste_ratio", rulesVersion: "rules-1", evidence: { ratio: 0.5 } })
      .returning();
    await reviewFlag(appDb, a.recruiter, flag!.id, { decision: "no_concern", note: "Synthetic review." });
    await markCriterion(appDb, a.recruiter, sessionId, { criterionIndex: 0, mark: 3 });
    await getCandidateReport(appDb, a.recruiter, sessionId);
    const p = await recordPlacement(appDb, a.recruiter, sessionId, { startDate: "2027-01-04" }, noon("2027-01-04"));
    await correctStartDate(appDb, a.recruiter, p.id, { startDate: "2027-01-05" }, noon("2027-01-06"));
    await ownerDb.insert(outcomePrompts).values({
      agencyId: a.agency.id,
      placementId: p.id,
      checkpoint: "WINDOW_END",
      kind: "first",
      dueDate: "2027-04-05",
      recipientUserId: a.recruiter.id,
      tokenHash: randomBytes(32),
      sentAt: noon("2027-04-05"),
      expiresAt: noon("2027-05-05"),
    });
    await recordOutcome(appDb, a.recruiter, p.id, { checkpoint: "WINDOW_END", result: "STAYED" }, noon("2027-04-06"));
    return { linkId, sessionId, candidateRef, placementId: p.id, flagId: flag!.id };
  }

  it("lets only an agency admin raise a request, for a reference the agency has, once at a time", async () => {
    const c = await fullCandidate();
    await expect(requestErasure(appDb, a.recruiter, { candidateRef: c.candidateRef })).rejects.toThrow(/permission/);
    await expect(requestErasure(appDb, a.admin, { candidateRef: "not-a-uuid" })).rejects.toThrow(/candidate reference/);
    await expect(requestErasure(appDb, a.admin, { candidateRef: crypto.randomUUID() })).rejects.toThrow(/No candidate/);
    const other = await makeAgency();
    await expect(requestErasure(appDb, other.admin, { candidateRef: c.candidateRef })).rejects.toThrow(/No candidate/);

    const now = noon("2027-03-01");
    const { dueBy } = await requestErasure(appDb, a.admin, { candidateRef: c.candidateRef }, now);
    expect(dueBy).toBe(addDays(londonToday(now), 30));
    await expect(requestErasure(appDb, a.admin, { candidateRef: c.candidateRef })).rejects.toThrow(/already waiting/);
    await expectDbError(asAgency(a.agency.id, sql`update erasure_requests set result = 'erased'`), /permission denied/);
    await expectDbError(asAgency(a.agency.id, sql`delete from erasure_requests`), /permission denied/);
  });

  it("erases every record for the candidate, leaves nothing that links back, and keeps only the request's ID, dates and result", async () => {
    const c = await fullCandidate();
    const bystander = await fullCandidate();
    const before = await Promise.all([c.candidateRef, c.sessionId, c.linkId, c.placementId, c.flagId].map(tablesContaining));
    expect(before.every((tables) => tables.length > 0)).toBe(true);

    const { id } = await requestErasure(appDb, a.admin, { candidateRef: c.candidateRef });
    const done = (await processErasureRequests(appDb)).find((d) => d.requestId === id)!;
    expect(done.result).toBe("erased");
    // Every record type is counted, and each one this candidate had was removed.
    expect(Object.keys(done.counts).sort()).toEqual(
      [
        "assessment_links",
        "assessment_sessions",
        "assistant_messages",
        "audit_entries_unlinked",
        "code_runs",
        "flag_reviews",
        "integrity_flags",
        "outcome_prompts",
        "placement_corrections",
        "placement_outcomes",
        "placements",
        "rubric_marks",
        "session_features",
        "telemetry_events",
        "work_files",
      ].sort(),
    );
    for (const k of [
      "assessment_links",
      "assessment_sessions",
      "telemetry_events",
      "work_files",
      "code_runs",
      "session_features",
      "integrity_flags",
      "flag_reviews",
      "rubric_marks",
      "placements",
      "placement_corrections",
      "outcome_prompts",
      "placement_outcomes",
      "audit_entries_unlinked",
    ]) {
      expect(done.counts[k], k).toBeGreaterThan(0);
    }

    // Nothing anywhere links back: not the reference, the session, the link, the placement or the flag.
    for (const value of [c.candidateRef, c.sessionId, c.linkId, c.placementId, c.flagId]) {
      expect(await tablesContaining(value), value).toEqual([]);
    }

    // The request keeps only its ID, dates and result.
    const [req] = await ownerDb.select().from(erasureRequests).where(eq(erasureRequests.id, id));
    expect(req).toMatchObject({ candidateRef: null, result: "erased" });
    expect(req!.erasedAt).toBeInstanceOf(Date);
    // Audit entries about the candidate now point at the request.
    const unlinked = await ownerDb.select().from(auditLog).where(eq(auditLog.targetId, id));
    expect(unlinked.map((e) => e.action)).toEqual(
      expect.arrayContaining(["candidate_link.created", "candidate_link.started", "candidate_report.viewed", "placement.recorded", "flag.reviewed", "erasure.requested", "erasure.completed"]),
    );

    // The other candidate is untouched.
    expect(await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, bystander.sessionId))).toHaveLength(1);
    expect(await ownerDb.select().from(placementOutcomes).where(eq(placementOutcomes.placementId, bystander.placementId))).toHaveLength(1);

    // The agency and StickHire staff see IDs, dates and results only.
    const own = (await listErasureRequests(appDb, a.admin)).find((r) => r.id === id)!;
    expect(Object.keys(own).sort()).toEqual(["dueBy", "erasedAt", "id", "requestedAt", "result"]);
    const staff = await makeUser(null, "stickhire_staff");
    const all = (await erasureOverview(appDb, staff)).find((r) => r.id === id)!;
    expect(Object.keys(all).sort()).toEqual(["dueBy", "erasedAt", "id", "requestedAt", "result"]);
    await expect(erasureOverview(appDb, a.admin)).rejects.toThrow(/permission/);
    await expect(listErasureRequests(appDb, staff)).rejects.toThrow(/permission/);
  });

  it("no longer copies rubric marks or flag decisions into the audit log", async () => {
    const entries = await ownerDb.execute<{ metadata: Record<string, unknown> | null }>(
      sql`select metadata from audit_log where action in ('rubric.marked', 'flag.reviewed')`,
    );
    expect(entries.rows.length).toBeGreaterThan(0);
    for (const e of entries.rows) {
      expect(e.metadata ?? {}).not.toHaveProperty("mark");
      expect(e.metadata ?? {}).not.toHaveProperty("decision");
    }
  });
});

describe("retention", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let assessmentId: string;
  const OLD = new Date("2020-01-10T12:00:00Z");

  beforeAll(async () => {
    a = await makeAgency();
    ({ assessmentId } = await makeAssessment(a.agency.id, a.admin.id));
  });

  /** A session that ended long ago, with its started link, written by the owner. */
  async function oldSession(endedAt = OLD) {
    const candidateRef = crypto.randomUUID();
    const [s] = await ownerDb
      .insert(assessmentSessions)
      .values({
        agencyId: a.agency.id,
        assessmentId,
        candidateRef,
        startedAt: endedAt,
        endedAt,
        endReason: "submitted",
        noticeVersion: NOTICE_VERSION,
        noticeAcknowledgedAt: endedAt,
      })
      .returning();
    const [l] = await ownerDb
      .insert(assessmentLinks)
      .values({
        agencyId: a.agency.id,
        assessmentId,
        candidateRef,
        tokenHash: randomBytes(32),
        expiresAt: endedAt,
        createdBy: a.admin.id,
        startedAt: endedAt,
        sessionId: s!.sessionId,
        resumeHash: randomBytes(32),
      })
      .returning();
    return { sessionId: s!.sessionId, linkId: l!.id };
  }

  /** A placement long settled, with a window-end outcome. */
  async function oldPlacement(sessionId: string, copied: boolean) {
    const [p] = await ownerDb
      .insert(placements)
      .values({
        agencyId: a.agency.id,
        sessionId,
        startDate: "2020-01-15",
        rebateWindowDays: 90,
        day30Prompt: false,
        windowEndDate: "2020-04-14",
        recordedBy: a.recruiter.id,
        copied,
      })
      .returning();
    await ownerDb.insert(placementOutcomes).values({
      agencyId: a.agency.id,
      sessionId,
      placementId: p!.id,
      checkpoint: "WINDOW_END",
      result: "STAYED",
      recordedBy: a.recruiter.id,
      source: "app",
      reportedAt: new Date("2020-04-15T12:00:00Z"),
    });
    return p!.id;
  }

  const sessionExists = async (id: string) =>
    (await ownerDb.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, id))).length === 1;
  const placementExists = async (id: string) => (await ownerDb.select().from(placements).where(eq(placements.id, id))).length === 1;

  it("has a minimum of 12 months for keeping assessments, in the app and the database", async () => {
    const base = { privacyContactEmail: "privacy@agency.example", workRetentionDays: 90 };
    await expect(updateAgencySettings(appDb, a.admin, { ...base, assessmentRetentionMonths: 11 })).rejects.toThrow(/at least 12 months/);
    await updateAgencySettings(appDb, a.admin, { ...base, assessmentRetentionMonths: 12 });
    await expectDbError(
      ownerDb.update(agencies).set({ assessmentRetentionMonths: 6 }).where(eq(agencies.id, a.agency.id)),
      /agencies_assessment_retention_range/,
    );
    const [row] = await ownerDb.select().from(agencies).where(eq(agencies.id, a.agency.id));
    expect(row!.assessmentRetentionMonths).toBe(12);
  });

  it("deletes old sessions and their links, but never one whose placement is still kept or not yet copied", async () => {
    const plain = await oldSession();
    const waiting = await oldSession();
    const waitingPlacement = await oldPlacement(waiting.sessionId, false);
    const copied = await oldSession();
    const copiedPlacement = await oldPlacement(copied.sessionId, true);
    const recent = await oldSession(new Date());

    const purged = await purgeExpiredData(appDb, new Date(), true);
    expect(await sessionExists(plain.sessionId)).toBe(false);
    expect(await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.id, plain.linkId))).toHaveLength(0);
    // Not yet copied while pooling is on: the placement and its session stay.
    expect(await placementExists(waitingPlacement)).toBe(true);
    expect(await sessionExists(waiting.sessionId)).toBe(true);
    // Copied and past 12 months: both go.
    expect(await placementExists(copiedPlacement)).toBe(false);
    expect(await sessionExists(copied.sessionId)).toBe(false);
    expect(await sessionExists(recent.sessionId)).toBe(true);
    const mine = purged.find((p) => p.agencyId === a.agency.id)!;
    expect(mine.sessionsDeleted).toBeGreaterThanOrEqual(2);
    expect(mine.linksDeleted).toBeGreaterThanOrEqual(2);
    const audit = await ownerDb.execute<{ metadata: Record<string, number> }>(
      sql`select metadata from audit_log where agency_id = ${a.agency.id} and action = 'retention.purged' order by id desc limit 1`,
    );
    expect(audit.rows[0]!.metadata.sessionsDeleted).toBe(mine.sessionsDeleted);

    // With pooling off there is nothing to wait for.
    await purgeExpiredData(appDb, new Date(), false);
    expect(await placementExists(waitingPlacement)).toBe(false);
    expect(await sessionExists(waiting.sessionId)).toBe(false);
  });

  it("deletes links never started 90 days after they expired", async () => {
    const mk = async (expiresAt: Date) =>
      (
        await ownerDb
          .insert(assessmentLinks)
          .values({ agencyId: a.agency.id, assessmentId, candidateRef: crypto.randomUUID(), tokenHash: randomBytes(32), expiresAt, createdBy: a.admin.id })
          .returning()
      )[0]!.id;
    const old = await mk(new Date(Date.now() - 91 * 86_400_000));
    const young = await mk(new Date(Date.now() - 89 * 86_400_000));
    await purgeExpiredData(appDb, new Date(), true);
    expect(await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.id, old))).toHaveLength(0);
    expect(await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.id, young))).toHaveLength(1);
  });

  it("deletes audit entries after 24 months, and the app still cannot change the audit log", async () => {
    const [old] = await ownerDb
      .insert(auditLog)
      .values({ agencyId: a.agency.id, actorRole: "system", action: "retention.purged", occurredAt: new Date(Date.now() - 25 * 31 * 86_400_000) })
      .returning();
    const [kept] = await ownerDb
      .insert(auditLog)
      .values({ agencyId: a.agency.id, actorRole: "system", action: "retention.purged", occurredAt: new Date(Date.now() - 23 * 30 * 86_400_000) })
      .returning();
    await purgeExpiredData(appDb, new Date(), true);
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.id, old!.id))).toHaveLength(0);
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.id, kept!.id))).toHaveLength(1);

    // Setting the maintenance switch gives the app nothing: it has no privilege to change the table.
    for (const stmt of [sql`delete from audit_log`, sql`update audit_log set action = 'x'`]) {
      await expectDbError(
        appDb.transaction(async (tx) => {
          await tx.execute(sql`select set_config('app.agency_id', ${a.agency.id}, true)`);
          await tx.execute(sql`select set_config('stickhire.audit_maintenance', 'on', true)`);
          await tx.execute(stmt);
        }),
        /permission denied/,
      );
    }
    // And the owner is still blocked unless the switch is on.
    await expectDbError(ownerDb.delete(auditLog).where(eq(auditLog.id, kept!.id)), /append-only/);
  });
});
