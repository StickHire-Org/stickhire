import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { outcomePrompts, placementCorrections, placementOutcomes, placements, sessionFeatures, users } from "@/db/schema";
import { purgeExpiredData } from "@/jobs/handlers";
import { updateAgencySettings } from "@/lib/agency-settings";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { submitSession } from "@/lib/candidate-session";
import {
  correctStartDate,
  listPlacements,
  type OutcomeEmail,
  recordOutcome,
  recordOutcomeByLink,
  recordPlacement,
  reportsGivenByAgency,
  sendDueOutcomePrompts,
  viewOutcomeLink,
} from "@/lib/outcomes";
import { getCandidateReport } from "@/lib/reports";
import { appDb, asAgency, expectDbError, makeAgency, makeAssessment, makeUser, ownerDb } from "../helpers/db";

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true };
/** 12:00 in London on a given date (GMT in winter, BST in summer: noon is safe either way). */
const noon = (date: string) => new Date(`${date}T11:00:00Z`);

describe("outcome loop", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
  });

  /** A finished assessment for agency a, ready to be placed. */
  async function finished(agency = a) {
    const { assessmentId } = await makeAssessment(agency.agency.id, agency.admin.id);
    const { token } = await inviteCandidate(appDb, agency.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    await submitSession(appDb, token, started.resumeSecret, { solution: "", tests: "" });
    return started.sessionId;
  }

  /** Runs the daily job and keeps only the emails for one placement's candidate. */
  async function send(now: Date, candidateRef?: string) {
    const emails: OutcomeEmail[] = [];
    await sendDueOutcomePrompts(appDb, { mailer: async (e) => void emails.push(e), baseUrl: "http://localhost:3000" }, now);
    return candidateRef ? emails.filter((e) => e.text.includes(candidateRef)) : emails;
  }
  const tokenOf = (email: OutcomeEmail) => email.text.match(/\/o\/([\w-]+)/)![1]!;
  const outcomesFor = (placementId: string) => ownerDb.select().from(placementOutcomes).where(eq(placementOutcomes.placementId, placementId));

  async function placed(startDate: string, now: Date, agency = a) {
    const sessionId = await finished(agency);
    const p = await recordPlacement(appDb, agency.recruiter, sessionId, { startDate }, now);
    const report = await getCandidateReport(appDb, agency.recruiter, sessionId);
    return { sessionId, placement: p, candidateRef: report.candidateRef };
  }

  describe("placements", () => {
    it("copies the agency's window onto the placement, so a later settings change does not alter it", async () => {
      const c = await makeAgency();
      await updateAgencySettings(appDb, c.admin, { privacyContactEmail: "privacy@agency.example", workRetentionDays: 90, rebateWindowDays: 60, day30Prompts: true });
      const { placement } = await placed("2027-01-10", noon("2027-01-05"), c);
      expect(placement).toMatchObject({ rebateWindowDays: 60, day30Prompt: true, windowEndDate: "2027-03-11" });

      await updateAgencySettings(appDb, c.admin, { privacyContactEmail: "privacy@agency.example", workRetentionDays: 90, rebateWindowDays: 120, day30Prompts: false });
      const [after] = await ownerDb.select().from(placements).where(eq(placements.id, placement.id));
      expect(after).toMatchObject({ rebateWindowDays: 60, day30Prompt: true, windowEndDate: "2027-03-11" });
    });

    it("refuses unfinished assessments, a second placement, and dates far from today", async () => {
      const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id);
      const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
      const started = await startCandidateSession(appDb, token, START);
      if (started.status !== "started") throw new Error("expected started");
      await expect(recordPlacement(appDb, a.recruiter, started.sessionId, { startDate: "2027-01-10" }, noon("2027-01-05"))).rejects.toThrow(/not finished/);

      const sessionId = await finished();
      await expect(recordPlacement(appDb, a.recruiter, sessionId, { startDate: "2027-02-30" })).rejects.toMatchObject({ kind: "invalid" });
      await expect(recordPlacement(appDb, a.recruiter, sessionId, { startDate: "2029-01-01" }, noon("2027-01-05"))).rejects.toThrow(/180 days/);
      await recordPlacement(appDb, a.recruiter, sessionId, { startDate: "2027-01-10" }, noon("2027-01-05"));
      await expect(recordPlacement(appDb, a.recruiter, sessionId, { startDate: "2027-01-11" }, noon("2027-01-05"))).rejects.toThrow(/already recorded/);
    });
  });

  describe("outcome emails", () => {
    it("asks at the end of the window, in London time, once, then reminds once a week later", async () => {
      // Window ends 2027-04-11 (90 days from 2027-01-11). London is on BST then (UTC+1).
      const { candidateRef } = await placed("2027-01-11", noon("2027-01-05"));
      expect(await send(new Date("2027-04-10T22:30:00Z"), candidateRef)).toHaveLength(0); // 23:30 on 10 April in London
      const first = await send(new Date("2027-04-10T23:30:00Z"), candidateRef); // 00:30 on 11 April in London
      expect(first).toHaveLength(1);
      expect(first[0]!.to).toBe(a.recruiter.email);
      expect(first[0]!.text).toContain("End of the 90-day rebate window".toLowerCase());
      expect(first[0]!.text).toContain("11 January 2027");

      expect(await send(noon("2027-04-12"), candidateRef)).toHaveLength(0); // already asked
      expect(await send(noon("2027-04-17"), candidateRef)).toHaveLength(0); // 6 days later
      const reminder = await send(noon("2027-04-18"), candidateRef);
      expect(reminder).toHaveLength(1);
      expect(reminder[0]!.subject).toMatch(/^Reminder:/);
      expect(await send(noon("2027-05-30"), candidateRef)).toHaveLength(0); // only one reminder
    });

    it("never puts names or anything but the role, reference and date in the email", async () => {
      const { candidateRef } = await placed("2027-01-11", noon("2027-01-05"));
      const [email] = await send(noon("2027-04-11"), candidateRef);
      expect(email!.text).not.toMatch(/admin|recruiter-|Synthetic Agency/);
      expect(email!.text).toContain(candidateRef);
    });

    it("asks at day 30 only when the placement was recorded with day-30 emails on", async () => {
      const c = await makeAgency();
      await updateAgencySettings(appDb, c.admin, { privacyContactEmail: "privacy@agency.example", workRetentionDays: 90, day30Prompts: true });
      const { candidateRef } = await placed("2027-01-11", noon("2027-01-05"), c);
      const day30 = await send(noon("2027-02-10"), candidateRef);
      expect(day30).toHaveLength(1);
      expect(day30[0]!.text).toContain("30 days after the start");
      const off = await placed("2027-01-11", noon("2027-01-05"));
      expect(await send(noon("2027-02-11"), off.candidateRef)).toHaveLength(0);
    });

    it("stops asking once the person has left", async () => {
      const c = await makeAgency();
      await updateAgencySettings(appDb, c.admin, { privacyContactEmail: "privacy@agency.example", workRetentionDays: 90, day30Prompts: true });
      const { placement, candidateRef } = await placed("2027-01-11", noon("2027-01-05"), c);
      await recordOutcome(appDb, c.recruiter, placement.id, { checkpoint: "DAY30", result: "LEFT", reason: "fit" }, noon("2027-02-01"));
      expect(await send(noon("2027-04-11"), candidateRef)).toHaveLength(0);
    });

    it("asks the longest-standing admin when the recruiter who placed the candidate has been deactivated", async () => {
      const c = await makeAgency();
      const { candidateRef } = await placed("2027-01-11", noon("2027-01-05"), c);
      await ownerDb.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, c.recruiter.id));
      const [email] = await send(noon("2027-04-11"), candidateRef);
      expect(email!.to).toBe(c.admin.email);
    });
  });

  describe("the email link", () => {
    it("opening the link (a GET) never records anything; pressing a button does, once", async () => {
      const { placement, candidateRef } = await placed("2027-01-11", noon("2027-01-05"));
      const [email] = await send(noon("2027-04-11"), candidateRef);
      const token = tokenOf(email!);

      for (let i = 0; i < 3; i++) expect((await viewOutcomeLink(appDb, token, noon("2027-04-12")))?.status).toBe("open");
      expect(await outcomesFor(placement.id)).toHaveLength(0);

      await recordOutcomeByLink(appDb, token, { result: "STAYED" }, noon("2027-04-12"));
      const rows = await outcomesFor(placement.id);
      expect(rows).toMatchObject([{ result: "STAYED", reasonCategory: null, source: "email_link", recordedBy: a.recruiter.id, checkpoint: "WINDOW_END" }]);
      expect((await viewOutcomeLink(appDb, token, noon("2027-04-12")))?.status).toBe("answered");

      // A second answer through the link is refused: corrections need sign-in.
      await expect(recordOutcomeByLink(appDb, token, { result: "LEFT", reason: "fit" }, noon("2027-04-12"))).rejects.toThrow(/sign in/);
      const audit = await asAgency<{ metadata: Record<string, string> }>(
        a.agency.id,
        sql`select metadata from audit_log where action = 'placement_outcome.recorded' and target_id = ${placement.id}`,
      );
      expect(audit.map((r) => r.metadata)).toEqual([{ via: "email link", checkpoint: "WINDOW_END" }]);
    });

    it("refuses an expired link, an unknown link, and a left answer with no reason", async () => {
      const { candidateRef } = await placed("2027-01-11", noon("2027-01-05"));
      const [email] = await send(noon("2027-04-11"), candidateRef);
      const token = tokenOf(email!);
      await expect(recordOutcomeByLink(appDb, token, { result: "LEFT" }, noon("2027-04-12"))).rejects.toThrow(/reason/);
      await expect(recordOutcomeByLink(appDb, token, { result: "STAYED" }, noon("2027-05-12"))).rejects.toThrow(/expired/);
      expect(await viewOutcomeLink(appDb, "x".repeat(43))).toBeNull();
      await expect(recordOutcomeByLink(appDb, "x".repeat(43), { result: "STAYED" })).rejects.toMatchObject({ kind: "not_found" });
    });
  });

  describe("recording while signed in", () => {
    it("adds corrections as new rows; the latest counts and the history is kept", async () => {
      const { placement, sessionId } = await placed("2027-01-11", noon("2027-01-05"));
      await recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "STAYED" }, noon("2027-04-11"));
      await recordOutcome(appDb, a.admin, placement.id, { checkpoint: "WINDOW_END", result: "REBATE", reason: "skills" }, noon("2027-04-12"));
      const report = await getCandidateReport(appDb, a.recruiter, sessionId);
      expect(report.placement?.checkpoints[0]?.history.map((h) => h.result)).toEqual(["REBATE", "STAYED"]);
    });

    it("checks dates, checkpoints and reasons", async () => {
      const { placement } = await placed("2027-01-11", noon("2027-01-05"));
      await expect(recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "STAYED" }, noon("2027-03-01"))).rejects.toThrow(/can be recorded from 11 April 2027/);
      await expect(recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "LEFT", reason: "fit" }, noon("2027-01-08"))).rejects.toThrow(/starts on/);
      await expect(recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "DAY30", result: "LEFT", reason: "fit" }, noon("2027-02-20"))).rejects.toThrow(/not asked/);
      await expect(recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "STAYED", reason: "fit" }, noon("2027-04-11"))).rejects.toThrow(/only given/);
      await expect(recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "LEFT", reason: "bored" }, noon("2027-02-20"))).rejects.toThrow(/list/);
      // A person can leave before the window ends.
      await recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "LEFT", reason: "left_for_other_offer" }, noon("2027-02-20"));
    });
  });

  describe("correcting a start date", () => {
    it("adds a correction, keeps the original, moves the window, audits it, and asks again on the new date", async () => {
      const { placement, sessionId, candidateRef } = await placed("2027-01-11", noon("2027-01-05"));
      expect(await send(noon("2027-04-11"), candidateRef)).toHaveLength(1); // window end, as first recorded

      await correctStartDate(appDb, a.recruiter, placement.id, { startDate: "2027-01-25" }, noon("2027-04-12"));
      const [row] = await ownerDb.select().from(placements).where(eq(placements.id, placement.id));
      expect(row).toMatchObject({ startDate: "2027-01-11", windowEndDate: "2027-04-11" }); // never edited
      const report = await getCandidateReport(appDb, a.recruiter, sessionId);
      expect(report.placement).toMatchObject({ startDate: "2027-01-25", windowEndDate: "2027-04-25", recordedStartDate: "2027-01-11" });
      expect(report.placement?.corrections).toHaveLength(1);

      // The old link now asks too early: "stayed" waits for the new date.
      expect(await send(noon("2027-04-24"), candidateRef)).toHaveLength(0);
      const again = await send(noon("2027-04-25"), candidateRef);
      expect(again).toHaveLength(1);
      expect(again[0]!.text).toContain("25 January 2027");

      const audit = await asAgency<{ metadata: unknown }>(
        a.agency.id,
        sql`select metadata from audit_log where action = 'placement.start_date_corrected' and target_id = ${placement.id}`,
      );
      expect(audit).toEqual([{ metadata: null }]);
      await expect(correctStartDate(appDb, a.recruiter, placement.id, { startDate: "2027-01-25" }, noon("2027-04-26"))).rejects.toThrow(/already/);
      await expect(correctStartDate(appDb, b.recruiter, placement.id, { startDate: "2027-01-20" }, noon("2027-04-26"))).rejects.toMatchObject({ kind: "not_found" });
    });
  });

  describe("retention", () => {
    it("deletes a placement, its outcomes, emails and corrections 12 months after the window ends, and keeps the session and scores", async () => {
      const c = await makeAgency();
      const { placement, sessionId, candidateRef } = await placed("2027-01-11", noon("2027-01-05"), c);
      await send(noon("2027-04-11"), candidateRef);
      await recordOutcome(appDb, c.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "STAYED" }, noon("2027-04-11"));
      await correctStartDate(appDb, c.recruiter, placement.id, { startDate: "2027-01-12" }, noon("2027-04-12")); // window ends 2027-04-12
      const count = async () => ({
        placements: (await ownerDb.select().from(placements).where(eq(placements.id, placement.id))).length,
        outcomes: (await outcomesFor(placement.id)).length,
        emails: (await ownerDb.select().from(outcomePrompts).where(eq(outcomePrompts.placementId, placement.id))).length,
        corrections: (await ownerDb.select().from(placementCorrections).where(eq(placementCorrections.placementId, placement.id))).length,
      });
      expect(await count()).toEqual({ placements: 1, outcomes: 1, emails: 1, corrections: 1 });

      // 12 April 2028 in London (BST): still kept. Uses the corrected window end.
      await purgeExpiredData(appDb, new Date("2028-04-12T22:30:00Z"));
      expect((await count()).placements).toBe(1);
      // 13 April 2028 in London (00:30 BST): deleted, with everything that hangs off it.
      const purged = await purgeExpiredData(appDb, new Date("2028-04-12T23:30:00Z"));
      expect(await count()).toEqual({ placements: 0, outcomes: 0, emails: 0, corrections: 0 });
      expect(purged.find((p) => p.agencyId === c.agency.id)?.placementsDeleted).toBe(1);
      expect(await ownerDb.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, sessionId))).toHaveLength(1);
    });
  });

  describe("reports given", () => {
    it("counts answered emails for the agency, and for StickHire staff as counts only", async () => {
      const c = await makeAgency();
      const one = await placed("2027-01-11", noon("2027-01-05"), c);
      await placed("2027-01-11", noon("2027-01-05"), c);
      await send(noon("2027-04-11")); // both are asked
      await recordOutcome(appDb, c.recruiter, one.placement.id, { checkpoint: "WINDOW_END", result: "STAYED" }, noon("2027-04-12"));

      expect((await listPlacements(appDb, c.recruiter)).reportsGiven).toEqual({ requested: 2, given: 1 });
      const staff = await makeUser(null, "stickhire_staff");
      const rows = await reportsGivenByAgency(appDb, staff);
      expect(rows.find((r) => r.agencyId === c.agency.id)).toEqual({ agencyId: c.agency.id, agencyName: expect.any(String), requested: 2, given: 1 });
      await expect(reportsGivenByAgency(appDb, c.admin)).rejects.toMatchObject({ kind: "forbidden" });
      await expect(listPlacements(appDb, staff)).rejects.toMatchObject({ kind: "forbidden" });
    });
  });

  describe("protection", () => {
    it("keeps placements and outcomes inside the agency", async () => {
      const { placement, sessionId } = await placed("2027-01-11", noon("2027-01-05"));
      await expect(recordOutcome(appDb, b.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "LEFT", reason: "fit" }, noon("2027-02-01"))).rejects.toMatchObject({ kind: "not_found" });
      await expect(recordPlacement(appDb, b.recruiter, sessionId, { startDate: "2027-01-11" }, noon("2027-01-05"))).rejects.toMatchObject({ kind: "not_found" });
      expect((await listPlacements(appDb, b.recruiter)).placements.some((p) => p.id === placement.id)).toBe(false);
    });

    it("does not let the app edit or delete placements, outcomes or sent emails", async () => {
      const { placement } = await placed("2027-01-11", noon("2027-01-05"));
      await recordOutcome(appDb, a.recruiter, placement.id, { checkpoint: "WINDOW_END", result: "STAYED" }, noon("2027-04-11"));
      for (const q of [
        sql`update placements set start_date = '2027-01-01' where id = ${placement.id}`,
        sql`delete from placements where id = ${placement.id}`,
        sql`update placement_outcomes set result = 'LEFT' where placement_id = ${placement.id}`,
        sql`delete from placement_outcomes where placement_id = ${placement.id}`,
        sql`delete from outcome_prompts where placement_id = ${placement.id}`,
      ]) {
        await expectDbError(asAgency(a.agency.id, q), /permission denied/);
      }
    });

    it("refuses a reason with 'stayed', or none with 'left', in the database too", async () => {
      const { placement } = await placed("2027-01-11", noon("2027-01-05"));
      const base = { agencyId: a.agency.id, placementId: placement.id, checkpoint: "WINDOW_END", recordedBy: a.recruiter.id, source: "app" };
      await expectDbError(ownerDb.insert(placementOutcomes).values({ ...base, result: "STAYED", reasonCategory: "fit" }), /reason_matches_result/);
      await expectDbError(ownerDb.insert(placementOutcomes).values({ ...base, result: "LEFT" }), /reason_matches_result/);
    });
  });
});
