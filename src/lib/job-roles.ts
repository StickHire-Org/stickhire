import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import {
  assessmentLinks,
  assessments,
  assessmentSessions,
  jobRoles,
  taskTemplates,
  taskTemplateVersions,
} from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { notFound } from "./errors";
import { parse, requireAgency, userActor } from "./guards";

export const jobRoleInput = z.object({
  title: z.string().trim().min(1, "Give the role a title.").max(200),
  description: z.string().trim().max(5000).optional(),
});

export interface JobRoleSummary {
  id: string;
  title: string;
  archived: boolean;
  createdAt: Date;
}

export async function listJobRoles(database: Db, actor: CurrentUser): Promise<JobRoleSummary[]> {
  const a = requireAgency(actor, "roles.manage");
  return withAgency(database, a.agencyId, async (tx) => {
    const rows = await tx
      .select({ id: jobRoles.id, title: jobRoles.title, archivedAt: jobRoles.archivedAt, createdAt: jobRoles.createdAt })
      .from(jobRoles)
      .orderBy(desc(jobRoles.createdAt));
    return rows.map(({ archivedAt, ...r }) => ({ ...r, archived: archivedAt !== null }));
  });
}

export async function createJobRole(database: Db, actor: CurrentUser, input: unknown): Promise<{ id: string }> {
  const a = requireAgency(actor, "roles.manage");
  const { title, description } = parse(jobRoleInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const [row] = await tx
      .insert(jobRoles)
      .values({ agencyId: a.agencyId, title, description: description || null, createdBy: a.id })
      .returning({ id: jobRoles.id });
    if (!row) throw new Error("Insert returned no row");
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "job_role.created",
      targetType: "job_role",
      targetId: row.id,
    });
    return row;
  });
}

export async function archiveJobRole(database: Db, actor: CurrentUser, jobRoleId: string): Promise<void> {
  const a = requireAgency(actor, "roles.manage");
  parse(z.uuid(), jobRoleId);
  await withAgency(database, a.agencyId, async (tx) => {
    const updated = await tx
      .update(jobRoles)
      .set({ archivedAt: new Date() })
      .where(and(eq(jobRoles.id, jobRoleId), isNull(jobRoles.archivedAt)))
      .returning({ id: jobRoles.id });
    if (updated.length === 0) throw notFound("Role not found.");
    // Close its open assessments so no new candidate can start.
    await tx
      .update(assessments)
      .set({ closedAt: new Date() })
      .where(and(eq(assessments.jobRoleId, jobRoleId), isNull(assessments.closedAt)));
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "job_role.archived",
      targetType: "job_role",
      targetId: jobRoleId,
    });
  });
}

export type LinkStatus = "not_started" | "in_progress" | "completed" | "expired" | "revoked";

/** The status a recruiter sees for one candidate link. */
export function linkStatus(
  link: { revokedAt: Date | null; startedAt: Date | null; expiresAt: Date },
  sessionEndedAt: Date | null,
  now = new Date(),
): LinkStatus {
  if (link.revokedAt) return "revoked";
  if (sessionEndedAt) return "completed";
  if (link.startedAt) return "in_progress";
  if (now > link.expiresAt) return "expired";
  return "not_started";
}

export interface CandidateLinkRow {
  linkId: string;
  candidateRef: string;
  status: LinkStatus;
  /** Set once the candidate has started; the report is at /candidates/{sessionId}. */
  sessionId: string | null;
  createdAt: Date;
  expiresAt: Date;
  timingSignalsEnabled: boolean;
}

export interface AssessmentDetail {
  id: string;
  templateId: string;
  templateName: string;
  templateVersion: number;
  timeLimitMinutes: number;
  closed: boolean;
  links: CandidateLinkRow[];
}

/**
 * A role with its assessments and candidate links. Shows pseudonymous
 * candidate references, so viewing it is recorded in the audit log.
 */
export async function getJobRole(database: Db, actor: CurrentUser, jobRoleId: string) {
  const a = requireAgency(actor, "roles.manage");
  parse(z.uuid(), jobRoleId);
  return withAgency(database, a.agencyId, async (tx) => {
    const [role] = await tx.select().from(jobRoles).where(eq(jobRoles.id, jobRoleId));
    if (!role) throw notFound("Role not found.");

    const rows = await tx
      .select({
        id: assessments.id,
        templateId: taskTemplates.id,
        templateName: taskTemplates.name,
        templateVersion: taskTemplateVersions.version,
        timeLimitMinutes: taskTemplateVersions.timeLimitMinutes,
        closedAt: assessments.closedAt,
      })
      .from(assessments)
      .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
      .innerJoin(taskTemplates, eq(taskTemplates.id, taskTemplateVersions.templateId))
      .where(eq(assessments.jobRoleId, jobRoleId))
      .orderBy(desc(assessments.createdAt));

    const links = await tx
      .select({
        assessmentId: assessmentLinks.assessmentId,
        linkId: assessmentLinks.id,
        candidateRef: assessmentLinks.candidateRef,
        createdAt: assessmentLinks.createdAt,
        expiresAt: assessmentLinks.expiresAt,
        startedAt: assessmentLinks.startedAt,
        revokedAt: assessmentLinks.revokedAt,
        timingSignalsEnabled: assessmentLinks.timingSignalsEnabled,
        sessionId: assessmentLinks.sessionId,
        sessionEndedAt: assessmentSessions.endedAt,
      })
      .from(assessmentLinks)
      .innerJoin(assessments, eq(assessments.id, assessmentLinks.assessmentId))
      .leftJoin(assessmentSessions, eq(assessmentSessions.sessionId, assessmentLinks.sessionId))
      .where(eq(assessments.jobRoleId, jobRoleId))
      .orderBy(asc(assessmentLinks.createdAt));

    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "job_role.viewed",
      targetType: "job_role",
      targetId: jobRoleId,
    });

    const now = new Date();
    const detail: AssessmentDetail[] = rows.map(({ closedAt, ...r }) => ({
      ...r,
      closed: closedAt !== null,
      links: links
        .filter((l) => l.assessmentId === r.id)
        .map((l) => ({
          linkId: l.linkId,
          candidateRef: l.candidateRef,
          status: linkStatus(l, l.sessionEndedAt, now),
          sessionId: l.sessionId,
          createdAt: l.createdAt,
          expiresAt: l.expiresAt,
          timingSignalsEnabled: l.timingSignalsEnabled,
        })),
    }));
    return {
      id: role.id,
      title: role.title,
      description: role.description,
      archived: role.archivedAt !== null,
      assessments: detail,
    };
  });
}
