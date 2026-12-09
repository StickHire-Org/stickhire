import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { agencies, assessmentLinks, assessments, jobRoles, taskTemplateVersions } from "@/db/schema";
import { recordAudit } from "./audit";
import { DEFAULT_LINK_TTL_HOURS, type IssuedLink, issueLink } from "./candidate-links";
import type { CurrentUser } from "./current-user";
import { invalid, notFound } from "./errors";
import { parse, requireAgency, userActor } from "./guards";

/**
 * Assessments (a job role paired with one fixed task template version) and
 * inviting candidates to them.
 */

export const assessmentInput = z.object({
  jobRoleId: z.uuid(),
  templateVersionId: z.uuid("Choose a task template."),
});

export async function createAssessment(database: Db, actor: CurrentUser, input: unknown): Promise<{ id: string }> {
  const a = requireAgency(actor, "roles.manage");
  const { jobRoleId, templateVersionId } = parse(assessmentInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const [role] = await tx.select().from(jobRoles).where(eq(jobRoles.id, jobRoleId));
    if (!role) throw notFound("Role not found.");
    if (role.archivedAt) throw invalid("This role is archived.");
    const [version] = await tx.select({ id: taskTemplateVersions.id }).from(taskTemplateVersions).where(eq(taskTemplateVersions.id, templateVersionId));
    if (!version) throw notFound("Template not found.");

    const [row] = await tx
      .insert(assessments)
      .values({ agencyId: a.agencyId, jobRoleId, templateVersionId, createdBy: a.id })
      .returning({ id: assessments.id });
    if (!row) throw new Error("Insert returned no row");
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "assessment.created",
      targetType: "assessment",
      targetId: row.id,
      metadata: { jobRoleId, templateVersionId },
    });
    return row;
  });
}

export async function closeAssessment(database: Db, actor: CurrentUser, assessmentId: string): Promise<void> {
  const a = requireAgency(actor, "roles.manage");
  parse(z.uuid(), assessmentId);
  await withAgency(database, a.agencyId, async (tx) => {
    const updated = await tx
      .update(assessments)
      .set({ closedAt: new Date() })
      .where(and(eq(assessments.id, assessmentId), isNull(assessments.closedAt)))
      .returning({ id: assessments.id });
    if (updated.length === 0) throw notFound("Assessment not found.");
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "assessment.closed",
      targetType: "assessment",
      targetId: assessmentId,
    });
  });
}

export const inviteInput = z.object({
  assessmentId: z.uuid(),
  ttlHours: z.coerce
    .number()
    .int()
    .min(1, "The link must last at least 1 hour.")
    .max(24 * 30, "The link can last at most 30 days.")
    .default(DEFAULT_LINK_TTL_HOURS),
  // Unchecked in the form means timing signals are on.
  timingSignalsOff: z.boolean().default(false),
});

/**
 * Invites one candidate. StickHire generates the pseudonymous candidate
 * reference; the recruiter records it in the agency's own system together
 * with the person. No name or email is given to StickHire.
 *
 * Invites are refused until the agency has set a privacy contact, because
 * the candidate notice must say where to send requests.
 */
export async function inviteCandidate(database: Db, actor: CurrentUser, input: unknown, now = new Date()): Promise<IssuedLink> {
  const a = requireAgency(actor, "candidates.invite");
  const { assessmentId, ttlHours, timingSignalsOff } = parse(inviteInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const [agency] = await tx.select({ contact: agencies.privacyContactEmail }).from(agencies).where(eq(agencies.id, a.agencyId));
    if (!agency?.contact) throw invalid("An agency admin must set the privacy contact in Settings before candidates can be invited.");
    const [assessment] = await tx.select().from(assessments).where(eq(assessments.id, assessmentId));
    if (!assessment) throw notFound("Assessment not found.");
    if (assessment.closedAt) throw invalid("This assessment is closed.");
    return issueLink(
      tx,
      a,
      { assessmentId, candidateRef: crypto.randomUUID(), ttlHours, timingSignalsEnabled: !timingSignalsOff },
      now,
    );
  });
}

/**
 * Issues a new link to the same candidate, for the same assessment and with
 * the same adjustment setting, and revokes every unused link that candidate
 * holds for it, so only one working link exists at a time. Used when a
 * candidate loses access, for example on a new device. Refused once any of
 * the candidate's links has started: the candidate keeps that one session.
 */
export async function reissueLink(database: Db, actor: CurrentUser, linkId: string, now = new Date()): Promise<IssuedLink> {
  const a = requireAgency(actor, "candidates.invite");
  parse(z.uuid(), linkId);
  return withAgency(database, a.agencyId, async (tx) => {
    const [old] = await tx.select().from(assessmentLinks).where(eq(assessmentLinks.id, linkId));
    if (!old) throw notFound("Link not found.");
    const [assessment] = await tx.select().from(assessments).where(eq(assessments.id, old.assessmentId));
    if (assessment?.closedAt) throw invalid("This assessment is closed.");

    // Lock all of this candidate's links for the assessment.
    const siblings = await tx
      .select()
      .from(assessmentLinks)
      .where(and(eq(assessmentLinks.assessmentId, old.assessmentId), eq(assessmentLinks.candidateRef, old.candidateRef)))
      .for("update");
    if (siblings.some((l) => l.sessionId)) {
      throw invalid("This candidate has already started. Their session cannot be moved to a new link.");
    }
    for (const l of siblings.filter((l) => !l.revokedAt)) {
      await tx.update(assessmentLinks).set({ revokedAt: now }).where(eq(assessmentLinks.id, l.id));
      await recordAudit(tx, {
        actor: userActor(a),
        agencyId: a.agencyId,
        action: "candidate_link.revoked",
        targetType: "assessment_link",
        targetId: l.id,
      });
    }
    return issueLink(
      tx,
      a,
      {
        assessmentId: old.assessmentId,
        candidateRef: old.candidateRef,
        ttlHours: DEFAULT_LINK_TTL_HOURS,
        timingSignalsEnabled: old.timingSignalsEnabled,
      },
      now,
      "candidate_link.reissued",
    );
  });
}
