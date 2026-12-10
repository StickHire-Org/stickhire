import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { type Tx, withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import {
  assessments,
  assessmentSessions,
  assistantMessages,
  codeRuns,
  FLAG_DECISIONS,
  type FlagDecision,
  type FlagRule,
  flagReviews,
  integrityFlags,
  jobRoles,
  MAX_MARK,
  type RubricCriterion,
  rubricMarks,
  sessionFeatures,
  taskTemplates,
  taskTemplateVersions,
  users,
  workFiles,
} from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { invalid, notFound } from "./errors";
import { type AgencyActor, parse, requireAgency, userActor } from "./guards";
import { type PlacementView, placementViews } from "./outcomes";
import type { SessionFeatures } from "./scoring/features";
import { type AiScore, aiCollaborationScore, type WorkScore, workScore } from "./scoring/scores";

/**
 * Reports for agency staff (ADR 008). Candidates see none of this.
 *
 * Every report is worked out from stored features, the rubric and the
 * latest recruiter marks each time it is opened, so it always reflects
 * the current marks. Opening a report, marking and reviewing a flag are
 * each recorded in the audit log.
 */

export interface FlagView {
  id: string;
  rule: FlagRule;
  rulesVersion: string;
  evidence: Record<string, number>;
  createdAt: Date;
  /** Newest first. The first entry is the current decision. */
  reviews: { decision: FlagDecision; note: string; reviewer: string; at: Date }[];
}

export interface MarkHistory {
  criterionIndex: number;
  criterionName: string;
  mark: number;
  marker: string;
  at: Date;
}

export interface CandidateReport {
  sessionId: string;
  candidateRef: string;
  roleId: string;
  roleTitle: string;
  templateName: string;
  templateVersion: number;
  language: string;
  instructions: string;
  startedAt: Date | null;
  endedAt: Date | null;
  endReason: string | null;
  timingSignalsEnabled: boolean;
  /** Null until the session's features have been worked out. */
  rulesVersion: string | null;
  features: SessionFeatures | null;
  work: WorkScore;
  ai: AiScore | null;
  flags: FlagView[];
  marks: MarkHistory[];
  /** Null once the work product has passed its retention period. */
  files: { solution: string; tests: string; notes: string } | null;
  messages: { sender: string; content: string }[];
  runs: { kind: string; status: string; passCount: number | null; failCount: number | null; createdAt: Date }[];
  /** Set once the agency records that this candidate was placed. */
  placement: PlacementView | null;
}

/** The latest mark per criterion index, from marks ordered newest first. */
function latestMarks(rows: { criterionIndex: number; mark: number }[]): Map<number, number> {
  const latest = new Map<number, number>();
  for (const r of rows) if (!latest.has(r.criterionIndex)) latest.set(r.criterionIndex, r.mark);
  return latest;
}

async function loadSession(tx: Tx, sessionId: string) {
  const [row] = await tx
    .select({
      session: assessmentSessions,
      roleId: jobRoles.id,
      roleTitle: jobRoles.title,
      templateName: taskTemplates.name,
      version: taskTemplateVersions,
    })
    .from(assessmentSessions)
    .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
    .innerJoin(jobRoles, eq(jobRoles.id, assessments.jobRoleId))
    .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
    .innerJoin(taskTemplates, eq(taskTemplates.id, taskTemplateVersions.templateId))
    .where(eq(assessmentSessions.sessionId, sessionId));
  if (!row) throw notFound("Candidate report not found.");
  return row;
}

async function loadMarks(tx: Tx, sessionIds: string[]) {
  if (sessionIds.length === 0) return [];
  return tx
    .select({
      sessionId: rubricMarks.sessionId,
      criterionIndex: rubricMarks.criterionIndex,
      criterionName: rubricMarks.criterionName,
      mark: rubricMarks.mark,
      marker: users.email,
      at: rubricMarks.createdAt,
    })
    .from(rubricMarks)
    .innerJoin(users, eq(users.id, rubricMarks.markedBy))
    .where(inArray(rubricMarks.sessionId, sessionIds))
    .orderBy(desc(rubricMarks.createdAt), desc(rubricMarks.id));
}

async function loadFlags(tx: Tx, sessionIds: string[]): Promise<(FlagView & { sessionId: string })[]> {
  if (sessionIds.length === 0) return [];
  const flags = await tx
    .select()
    .from(integrityFlags)
    .where(inArray(integrityFlags.sessionId, sessionIds))
    .orderBy(asc(integrityFlags.createdAt));
  if (flags.length === 0) return [];
  const reviews = await tx
    .select({
      flagId: flagReviews.flagId,
      decision: flagReviews.decision,
      note: flagReviews.note,
      reviewer: users.email,
      at: flagReviews.createdAt,
    })
    .from(flagReviews)
    .innerJoin(users, eq(users.id, flagReviews.reviewedBy))
    .where(inArray(flagReviews.flagId, flags.map((f) => f.id)))
    .orderBy(desc(flagReviews.createdAt), desc(flagReviews.id));
  return flags.map((f) => ({
    id: f.id,
    sessionId: f.sessionId,
    rule: f.rule as FlagRule,
    rulesVersion: f.rulesVersion,
    evidence: f.evidence,
    createdAt: f.createdAt,
    reviews: reviews
      .filter((r) => r.flagId === f.id)
      .map((r) => ({ decision: r.decision as FlagDecision, note: r.note, reviewer: r.reviewer, at: r.at })),
  }));
}

export async function getCandidateReport(database: Db, actor: CurrentUser, sessionId: string): Promise<CandidateReport> {
  const a = requireAgency(actor, "reports.view");
  parse(z.uuid("Candidate report not found."), sessionId);
  return withAgency(database, a.agencyId, async (tx) => {
    const row = await loadSession(tx, sessionId);
    const { session, version } = row;
    if (!session.endedAt) throw notFound("This assessment has not finished yet.");

    const [stored] = await tx.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, sessionId));
    const features = (stored?.features as SessionFeatures | undefined) ?? null;
    const marks = await loadMarks(tx, [sessionId]);
    const flags = await loadFlags(tx, [sessionId]);
    const files = await tx.select().from(workFiles).where(eq(workFiles.sessionId, sessionId));
    const messages = await tx
      .select({ sender: assistantMessages.sender, content: assistantMessages.content })
      .from(assistantMessages)
      .where(eq(assistantMessages.sessionId, sessionId))
      .orderBy(asc(assistantMessages.createdAt));
    const runs = await tx
      .select({
        kind: codeRuns.kind,
        status: codeRuns.status,
        passCount: codeRuns.passCount,
        failCount: codeRuns.failCount,
        createdAt: codeRuns.createdAt,
      })
      .from(codeRuns)
      .where(eq(codeRuns.sessionId, sessionId))
      .orderBy(asc(codeRuns.createdAt));

    const [placement] = await placementViews(tx, { sessionId });

    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "candidate_report.viewed",
      targetType: "assessment_session",
      targetId: sessionId,
    });

    const file = (name: string) => files.find((f) => f.file === name)?.content ?? "";
    return {
      sessionId,
      candidateRef: session.candidateRef,
      roleId: row.roleId,
      roleTitle: row.roleTitle,
      templateName: row.templateName,
      templateVersion: version.version,
      language: version.language,
      instructions: version.instructions,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      endReason: session.endReason,
      timingSignalsEnabled: session.timingSignalsEnabled,
      rulesVersion: stored?.rulesVersion ?? null,
      features,
      work: workScore(version.rubric, features?.hiddenTests ?? null, latestMarks(marks)),
      ai: features ? aiCollaborationScore(features.assistant) : null,
      flags,
      marks,
      files: files.length > 0 ? { solution: file("solution"), tests: file("tests"), notes: file("notes") } : null,
      messages,
      runs,
      placement: placement ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Marking and flag review: each adds a row; nothing is overwritten.
// ---------------------------------------------------------------------------

export const markInput = z.object({
  criterionIndex: z.coerce.number().int().min(0).max(9),
  mark: z.coerce
    .number("Choose a mark.")
    .int()
    .min(0, `Marks are 0 to ${MAX_MARK}.`)
    .max(MAX_MARK, `Marks are 0 to ${MAX_MARK}.`),
});

/** Records a recruiter's mark for one criterion. Re-marking adds a new mark; the latest counts. */
export async function markCriterion(database: Db, actor: CurrentUser, sessionId: string, input: unknown) {
  const a = requireAgency(actor, "work.mark");
  parse(z.uuid(), sessionId);
  const { criterionIndex, mark } = parse(markInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const { session, version } = await loadSession(tx, sessionId);
    if (!session.endedAt) throw invalid("This assessment has not finished yet.");
    const [stored] = await tx.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, sessionId));
    const hidden = (stored?.features as SessionFeatures | undefined)?.hiddenTests ?? null;
    const criterion = workScore(version.rubric, hidden, new Map()).criteria[criterionIndex];
    if (!criterion) throw invalid("That criterion is not in this rubric.");
    if (!criterion.needsRecruiter) throw invalid("This criterion is marked by the hidden tests.");

    await tx.insert(rubricMarks).values({
      sessionId,
      agencyId: a.agencyId,
      criterionIndex,
      criterionName: criterion.name,
      mark,
      markedBy: a.id,
    });
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "rubric.marked",
      targetType: "assessment_session",
      targetId: sessionId,
      // The criterion only, not the mark: the audit log is kept for 24
      // months, which can outlive the marks themselves (ADR 010).
      metadata: { criterionIndex },
    });
  });
}

export const reviewInput = z.object({
  decision: z.enum(FLAG_DECISIONS, "Choose a decision."),
  note: z.string().trim().max(500, "Notes are limited to 500 characters.").default(""),
});

/** Records a person's decision on a flag. Changing it later adds a new decision; the latest counts. */
export async function reviewFlag(database: Db, actor: CurrentUser, flagId: string, input: unknown) {
  const a = requireAgency(actor, "flags.review");
  parse(z.uuid(), flagId);
  const { decision, note } = parse(reviewInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const [flag] = await tx.select().from(integrityFlags).where(eq(integrityFlags.id, flagId));
    if (!flag) throw notFound("Flag not found.");
    await tx.insert(flagReviews).values({ flagId, agencyId: a.agencyId, decision, note, reviewedBy: a.id });
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "flag.reviewed",
      targetType: "integrity_flag",
      targetId: flagId,
      // No decision here, for the same reason as marks above.
    });
    return { sessionId: flag.sessionId };
  });
}

// ---------------------------------------------------------------------------
// Review queue and role report
// ---------------------------------------------------------------------------

export interface QueueItem {
  flagId: string;
  sessionId: string;
  candidateRef: string;
  roleTitle: string;
  rule: FlagRule;
  createdAt: Date;
  decision: FlagDecision | null;
}

/** Every flag in the agency, those with no decision yet first. */
export async function listReviewQueue(database: Db, actor: CurrentUser): Promise<QueueItem[]> {
  const a = requireAgency(actor, "flags.review");
  return withAgency(database, a.agencyId, async (tx) => {
    const rows = await tx
      .select({
        flagId: integrityFlags.id,
        sessionId: integrityFlags.sessionId,
        candidateRef: assessmentSessions.candidateRef,
        roleTitle: jobRoles.title,
        rule: integrityFlags.rule,
        createdAt: integrityFlags.createdAt,
      })
      .from(integrityFlags)
      .innerJoin(assessmentSessions, eq(assessmentSessions.sessionId, integrityFlags.sessionId))
      .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
      .innerJoin(jobRoles, eq(jobRoles.id, assessments.jobRoleId))
      .orderBy(asc(integrityFlags.createdAt));
    const reviews =
      rows.length === 0
        ? []
        : await tx
            .select({ flagId: flagReviews.flagId, decision: flagReviews.decision })
            .from(flagReviews)
            .where(inArray(flagReviews.flagId, rows.map((r) => r.flagId)))
            .orderBy(desc(flagReviews.createdAt), desc(flagReviews.id));
    await recordAudit(tx, { actor: userActor(a), agencyId: a.agencyId, action: "review_queue.viewed" });
    const items = rows.map((r) => ({
      ...r,
      rule: r.rule as FlagRule,
      decision: (reviews.find((v) => v.flagId === r.flagId)?.decision ?? null) as FlagDecision | null,
    }));
    return [...items.filter((i) => i.decision === null), ...items.filter((i) => i.decision !== null)];
  });
}

export interface RoleReportRow {
  sessionId: string;
  candidateRef: string;
  templateName: string;
  templateVersion: number;
  endedAt: Date;
  endReason: string | null;
  timingSignalsEnabled: boolean;
  work: WorkScore;
  ai: AiScore | null;
  flagsOpen: number;
  flagsTotal: number;
}

/** Every finished session for a role, for an overview. Not a ranking: rows are in the order the candidates finished. */
export async function getRoleReport(database: Db, actor: CurrentUser, jobRoleId: string) {
  const a: AgencyActor = requireAgency(actor, "reports.view");
  parse(z.uuid("Role not found."), jobRoleId);
  return withAgency(database, a.agencyId, async (tx) => {
    const [role] = await tx.select().from(jobRoles).where(eq(jobRoles.id, jobRoleId));
    if (!role) throw notFound("Role not found.");
    const sessions = await tx
      .select({
        session: assessmentSessions,
        templateName: taskTemplates.name,
        templateVersion: taskTemplateVersions.version,
        rubric: taskTemplateVersions.rubric,
      })
      .from(assessmentSessions)
      .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
      .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
      .innerJoin(taskTemplates, eq(taskTemplates.id, taskTemplateVersions.templateId))
      .where(and(eq(assessments.jobRoleId, jobRoleId), isNotNull(assessmentSessions.endedAt)))
      .orderBy(asc(assessmentSessions.endedAt));
    const ids = sessions.map((s) => s.session.sessionId);
    const stored = ids.length === 0 ? [] : await tx.select().from(sessionFeatures).where(inArray(sessionFeatures.sessionId, ids));
    const marks = await loadMarks(tx, ids);
    const flags = await loadFlags(tx, ids);

    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "role_report.viewed",
      targetType: "job_role",
      targetId: jobRoleId,
    });

    const rows: RoleReportRow[] = sessions.map(({ session, templateName, templateVersion, rubric }) => {
      const features = (stored.find((f) => f.sessionId === session.sessionId)?.features as SessionFeatures | undefined) ?? null;
      const own = flags.filter((f) => f.sessionId === session.sessionId);
      return {
        sessionId: session.sessionId,
        candidateRef: session.candidateRef,
        templateName,
        templateVersion,
        endedAt: session.endedAt!,
        endReason: session.endReason,
        timingSignalsEnabled: session.timingSignalsEnabled,
        work: workScore(rubric as RubricCriterion[], features?.hiddenTests ?? null, latestMarks(marks.filter((m) => m.sessionId === session.sessionId))),
        ai: features ? aiCollaborationScore(features.assistant) : null,
        flagsOpen: own.filter((f) => f.reviews.length === 0).length,
        flagsTotal: own.length,
      };
    });
    return { id: role.id, title: role.title, rows };
  });
}

export interface SessionScores {
  rulesVersion: string | null;
  work: WorkScore;
  ai: AiScore | null;
}

/**
 * The current scores for some sessions, worked out the same way as the
 * reports. Runs under the caller's agency context, so it sees only that
 * agency's sessions. Used when copying placements into the pool.
 */
export async function scoresForSessions(tx: Tx, sessionIds: string[]): Promise<Map<string, SessionScores>> {
  const result = new Map<string, SessionScores>();
  if (sessionIds.length === 0) return result;
  const sessions = await tx
    .select({ sessionId: assessmentSessions.sessionId, rubric: taskTemplateVersions.rubric })
    .from(assessmentSessions)
    .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
    .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
    .where(inArray(assessmentSessions.sessionId, sessionIds));
  const stored = await tx.select().from(sessionFeatures).where(inArray(sessionFeatures.sessionId, sessionIds));
  const marks = await loadMarks(tx, sessionIds);
  for (const { sessionId, rubric } of sessions) {
    const row = stored.find((f) => f.sessionId === sessionId);
    const features = (row?.features as SessionFeatures | undefined) ?? null;
    result.set(sessionId, {
      rulesVersion: row?.rulesVersion ?? null,
      work: workScore(rubric as RubricCriterion[], features?.hiddenTests ?? null, latestMarks(marks.filter((m) => m.sessionId === sessionId))),
      ai: features ? aiCollaborationScore(features.assistant) : null,
    });
  }
  return result;
}
