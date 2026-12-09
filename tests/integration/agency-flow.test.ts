import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withAgency } from "@/db/agency-scope";
import { agencies, assessmentLinks, taskTemplateVersions } from "@/db/schema";
import { getAgencySettings, updateAgencySettings } from "@/lib/agency-settings";
import { closeAssessment, createAssessment, inviteCandidate, reissueLink } from "@/lib/assessments";
import { startCandidateSession, viewCandidateLink } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { archiveJobRole, createJobRole, getJobRole, listJobRoles } from "@/lib/job-roles";
import { addTemplateVersion, createTemplate, getTemplate, listTemplateChoices } from "@/lib/task-templates";
import { appDb, asAgency, expectDbError, makeAgency, ownerDb, SAMPLE_RUBRIC } from "../helpers/db";

const TEMPLATE = {
  name: "Fix the order total",
  instructions: "Synthetic task: fix the bug.",
  timeLimitMinutes: 30,
  assistantEnabled: true,
  rubric: SAMPLE_RUBRIC,
};

describe("agency flow", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
  });

  describe("settings", () => {
    it("an admin sets the privacy contact and retention; a recruiter cannot", async () => {
      await updateAgencySettings(appDb, a.admin, { privacyContactEmail: " Privacy@Agency-A.example ", workRetentionDays: "60" });
      expect(await getAgencySettings(appDb, a.recruiter)).toMatchObject({
        privacyContactEmail: "privacy@agency-a.example",
        workRetentionDays: 60,
      });
      await expect(
        updateAgencySettings(appDb, a.recruiter, { privacyContactEmail: "x@agency.example", workRetentionDays: 30 }),
      ).rejects.toMatchObject({ kind: "forbidden" });
    });

    it("rejects retention outside 1 to 365 days and a bad email", async () => {
      for (const bad of [
        { privacyContactEmail: "p@agency.example", workRetentionDays: 0 },
        { privacyContactEmail: "p@agency.example", workRetentionDays: 366 },
        { privacyContactEmail: "p@agency.example", workRetentionDays: 1.5 },
        { privacyContactEmail: "not-an-email", workRetentionDays: 30 },
      ]) {
        await expect(updateAgencySettings(appDb, a.admin, bad)).rejects.toMatchObject({ kind: "invalid" });
      }
    });

    it("the app cannot rename an agency or change another agency's settings", async () => {
      await expectDbError(
        withAgency(appDb, a.agency.id, (tx) => tx.update(agencies).set({ name: "Renamed" }).where(eq(agencies.id, a.agency.id))),
        /permission denied/,
      );
      const res = await withAgency(appDb, a.agency.id, (tx) =>
        tx.update(agencies).set({ workRetentionDays: 1 }).where(eq(agencies.id, b.agency.id)).returning(),
      );
      expect(res).toHaveLength(0);
    });
  });

  describe("task templates", () => {
    it("validates the rubric", async () => {
      const cases = [
        [],
        [{ name: "A", description: "", weight: 50 }],
        [
          { name: "A", description: "", weight: 50 },
          { name: "a", description: "", weight: 50 },
        ],
        [{ name: "", description: "", weight: 100 }],
        [{ name: "A", description: "", weight: 0 }, { name: "B", description: "", weight: 100 }],
      ];
      for (const rubric of cases) {
        await expect(createTemplate(appDb, a.recruiter, { ...TEMPLATE, rubric })).rejects.toMatchObject({ kind: "invalid" });
      }
    });

    it("validates the time limit and instructions", async () => {
      await expect(createTemplate(appDb, a.recruiter, { ...TEMPLATE, timeLimitMinutes: 2 })).rejects.toMatchObject({ kind: "invalid" });
      await expect(createTemplate(appDb, a.recruiter, { ...TEMPLATE, instructions: "  " })).rejects.toMatchObject({ kind: "invalid" });
    });

    it("editing writes a new version and leaves earlier versions unchanged", async () => {
      const { templateId, versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { version } = await addTemplateVersion(appDb, a.recruiter, templateId, {
        ...TEMPLATE,
        instructions: "Changed instructions.",
      });
      expect(version).toBe(2);
      const t = await getTemplate(appDb, a.recruiter, templateId);
      expect(t.versions.map((v) => v.version)).toEqual([2, 1]);
      const [v1] = await ownerDb.select().from(taskTemplateVersions).where(eq(taskTemplateVersions.id, versionId));
      expect(v1?.instructions).toBe(TEMPLATE.instructions);
    });

    it("the database refuses to change or delete a template version", async () => {
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      await expectDbError(
        withAgency(appDb, a.agency.id, (tx) =>
          tx.update(taskTemplateVersions).set({ instructions: "edited" }).where(eq(taskTemplateVersions.id, versionId)),
        ),
        /permission denied/,
      );
      await expectDbError(
        withAgency(appDb, a.agency.id, (tx) => tx.delete(taskTemplateVersions).where(eq(taskTemplateVersions.id, versionId))),
        /permission denied/,
      );
    });

    it("two edits at the same moment get different version numbers", async () => {
      const { templateId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const results = await Promise.all([
        addTemplateVersion(appDb, a.recruiter, templateId, TEMPLATE),
        addTemplateVersion(appDb, a.recruiter, templateId, TEMPLATE),
      ]);
      expect(results.map((r) => r.version).sort()).toEqual([2, 3]);
    });

    it("another agency cannot read or edit the template", async () => {
      const { templateId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      await expect(getTemplate(appDb, b.admin, templateId)).rejects.toMatchObject({ kind: "not_found" });
      await expect(addTemplateVersion(appDb, b.admin, templateId, TEMPLATE)).rejects.toMatchObject({ kind: "not_found" });
    });

    it("template choices offer each template's latest version", async () => {
      const { templateId } = await createTemplate(appDb, a.recruiter, { ...TEMPLATE, name: "Latest check" });
      const { versionId } = await addTemplateVersion(appDb, a.recruiter, templateId, TEMPLATE);
      const choice = (await listTemplateChoices(appDb, a.recruiter)).find((c) => c.name === "Latest check");
      expect(choice).toMatchObject({ versionId, version: 2 });
    });
  });

  describe("roles, assessments and invites", () => {
    it("a recruiter runs the whole flow, and the role page shows link statuses", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Backend Engineer" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });

      const notStarted = await inviteCandidate(appDb, a.recruiter, { assessmentId });
      const started = await inviteCandidate(appDb, a.recruiter, { assessmentId, timingSignalsOff: true });
      await startCandidateSession(appDb, started.token, { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });

      const role = await getJobRole(appDb, a.recruiter, roleId);
      const links = role.assessments[0]!.links;
      expect(links.find((l) => l.linkId === notStarted.linkId)?.status).toBe("not_started");
      expect(links.find((l) => l.linkId === started.linkId)).toMatchObject({ status: "in_progress", timingSignalsEnabled: false });
      expect((await listJobRoles(appDb, a.recruiter)).map((r) => r.id)).toContain(roleId);
    });

    it("invites need a privacy contact", async () => {
      const c = await makeAgency();
      await ownerDb.update(agencies).set({ privacyContactEmail: null }).where(eq(agencies.id, c.agency.id));
      const { id: roleId } = await createJobRole(appDb, c.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, c.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, c.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      await expect(inviteCandidate(appDb, c.recruiter, { assessmentId })).rejects.toThrow(/privacy contact/);
    });

    it("an assessment cannot use another agency's role or template", async () => {
      const { id: roleA } = await createJobRole(appDb, a.recruiter, { title: "Role A" });
      const { versionId: versionB } = await createTemplate(appDb, b.recruiter, TEMPLATE);
      await expect(createAssessment(appDb, a.recruiter, { jobRoleId: roleA, templateVersionId: versionB })).rejects.toMatchObject({
        kind: "not_found",
      });
      await expect(getJobRole(appDb, b.admin, roleA)).rejects.toMatchObject({ kind: "not_found" });
    });

    it("another agency cannot invite to the assessment", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      await expect(inviteCandidate(appDb, b.recruiter, { assessmentId })).rejects.toMatchObject({ kind: "not_found" });
    });

    it("the database will not let an assessment's role or template change", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      await expectDbError(
        withAgency(appDb, a.agency.id, (tx) => tx.execute(sql`update assessments set job_role_id = ${roleId} where id = ${id}`)),
        /permission denied/,
      );
    });

    it("closing an assessment stops new invites; archiving a role closes its assessments", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: first } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      await closeAssessment(appDb, a.recruiter, first);
      await expect(inviteCandidate(appDb, a.recruiter, { assessmentId: first })).rejects.toThrow(/closed/);

      const { id: second } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      await archiveJobRole(appDb, a.recruiter, roleId);
      await expect(inviteCandidate(appDb, a.recruiter, { assessmentId: second })).rejects.toThrow(/closed/);
      await expect(createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId })).rejects.toThrow(/archived/);
    });

    it("reissuing revokes the old link and keeps the candidate reference and adjustment", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      const old = await inviteCandidate(appDb, a.recruiter, { assessmentId, timingSignalsOff: true });
      const fresh = await reissueLink(appDb, a.recruiter, old.linkId);

      expect(fresh.candidateRef).toBe(old.candidateRef);
      expect(fresh.token).not.toBe(old.token);
      expect((await viewCandidateLink(appDb, old.token, null)).state).toBe("revoked");
      const view = await viewCandidateLink(appDb, fresh.token, null);
      expect(view.state === "ready" && view.timingSignalsPreset).toBe(false);
      const audit = await asAgency(a.agency.id, sql`select 1 from audit_log where action = 'candidate_link.reissued' and target_id = ${fresh.linkId}`);
      expect(audit).toHaveLength(1);
    });

    it("reissuing an old link still leaves the candidate with exactly one working link", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      const first = await inviteCandidate(appDb, a.recruiter, { assessmentId });
      const second = await reissueLink(appDb, a.recruiter, first.linkId);
      // Reissue again from the first (already revoked) link.
      const third = await reissueLink(appDb, a.recruiter, first.linkId);
      expect((await viewCandidateLink(appDb, second.token, null)).state).toBe("revoked");
      expect((await viewCandidateLink(appDb, third.token, null)).state).toBe("ready");
      const active = await ownerDb
        .select()
        .from(assessmentLinks)
        .where(sql`candidate_ref = ${first.candidateRef} and revoked_at is null`);
      expect(active).toHaveLength(1);
    });

    it("once a candidate has started, none of their links can be reissued", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      const first = await inviteCandidate(appDb, a.recruiter, { assessmentId });
      const second = await reissueLink(appDb, a.recruiter, first.linkId);
      await startCandidateSession(appDb, second.token, { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });
      await expect(reissueLink(appDb, a.recruiter, first.linkId)).rejects.toMatchObject({ kind: "invalid" });
    });

    it("a started link cannot be reissued", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Role" });
      const { versionId } = await createTemplate(appDb, a.recruiter, TEMPLATE);
      const { id: assessmentId } = await createAssessment(appDb, a.recruiter, { jobRoleId: roleId, templateVersionId: versionId });
      const link = await inviteCandidate(appDb, a.recruiter, { assessmentId });
      await startCandidateSession(appDb, link.token, { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });
      await expect(reissueLink(appDb, a.recruiter, link.linkId)).rejects.toMatchObject({ kind: "invalid" });
    });

    it("StickHire never receives a candidate name or email: links hold only a generated reference", async () => {
      const cols = await ownerDb.execute<{ column_name: string }>(
        sql`select column_name from information_schema.columns where table_name in ('assessment_links', 'assessment_sessions')`,
      );
      const names = cols.rows.map((r) => r.column_name);
      expect(names.some((n) => /email|name|phone/.test(n))).toBe(false);
      const [row] = await ownerDb.select({ ref: assessmentLinks.candidateRef }).from(assessmentLinks).limit(1);
      expect(row?.ref).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("viewing a role is audited", async () => {
      const { id: roleId } = await createJobRole(appDb, a.recruiter, { title: "Audited" });
      await getJobRole(appDb, a.recruiter, roleId);
      const rows = await asAgency(a.agency.id, sql`select 1 from audit_log where action = 'job_role.viewed' and target_id = ${roleId}`);
      expect(rows).toHaveLength(1);
    });
  });
});
