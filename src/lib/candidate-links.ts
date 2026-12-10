import { timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { type Tx, withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import {
  agencies,
  assessmentLinks,
  assessments,
  assessmentSessions,
  jobRoles,
  taskTemplateVersions,
} from "@/db/schema";
import { recordAudit } from "./audit";
import { DEADLINE_GRACE_SECONDS, endSession, writeStarterFiles } from "./candidate-session";
import { hashToken, newToken } from "./tokens";
import { NOTICE_VERSION, type NoticeFacts } from "./candidate-notice";
import type { CurrentUser } from "./current-user";
import { forbidden, invalid, notFound } from "./errors";
import { can } from "./permissions";

/**
 * Candidate access by single-use link (ADR 003). Candidates have no account
 * and StickHire never stores their email address: the agency sends the link.
 *
 * - The token is 32 random bytes (256 bits). Only its SHA-256 hash is
 *   stored, so a database leak does not reveal working links. A fast hash
 *   is enough because the token is random, not a guessable password.
 * - Opening the link shows the candidate notice. Nothing starts until the
 *   candidate confirms they have read it.
 * - A link can start a session once. Starting returns a separate resume
 *   secret that the candidate's browser keeps in a cookie, so a refresh or
 *   dropped connection resumes the same session. Anyone else holding the
 *   link cannot start a second session.
 * - Expiry stops new starts. It does not cut off a session in progress.
 * - The agency can revoke a link and issue a new one.
 */

export const DEFAULT_LINK_TTL_HOURS = 72;

export { hashToken, newToken };

function looksLikeToken(token: string): boolean {
  return token.length >= 20 && token.length <= 100 && /^[A-Za-z0-9_-]+$/.test(token);
}

// ---------------------------------------------------------------------------
// Agency side: issuing and revoking links
// ---------------------------------------------------------------------------

export interface IssuedLink {
  linkId: string;
  token: string;
  expiresAt: Date;
  candidateRef: string;
}

/**
 * Writes a new link inside the caller's agency transaction. Callers check
 * permissions and that the assessment is open (see src/lib/assessments.ts).
 * The token is returned once, to be put in the link. It is not stored.
 */
export async function issueLink(
  tx: Tx,
  actor: CurrentUser & { agencyId: string },
  input: { assessmentId: string; candidateRef: string; ttlHours: number; timingSignalsEnabled: boolean },
  now: Date,
  action: "candidate_link.created" | "candidate_link.reissued" = "candidate_link.created",
): Promise<IssuedLink> {
  const token = newToken();
  const expiresAt = new Date(now.getTime() + input.ttlHours * 3_600_000);
  const [link] = await tx
    .insert(assessmentLinks)
    .values({
      agencyId: actor.agencyId,
      assessmentId: input.assessmentId,
      candidateRef: input.candidateRef,
      tokenHash: hashToken(token),
      expiresAt,
      createdBy: actor.id,
      timingSignalsEnabled: input.timingSignalsEnabled,
    })
    .returning({ id: assessmentLinks.id });
  if (!link) throw new Error("Insert returned no row");
  await recordAudit(tx, {
    actor: { kind: "user", userId: actor.id, role: actor.role },
    agencyId: actor.agencyId,
    action,
    targetType: "assessment_link",
    targetId: link.id,
    metadata: { ttlHours: input.ttlHours, timingSignalsEnabled: input.timingSignalsEnabled },
  });
  return { linkId: link.id, token, expiresAt, candidateRef: input.candidateRef };
}

export async function revokeCandidateLink(database: Db, actor: CurrentUser, linkId: string): Promise<void> {
  if (!actor.agencyId || !can(actor.role, "candidates.invite")) throw forbidden();
  if (!z.uuid().safeParse(linkId).success) throw invalid("Invalid link id.");
  const agencyId = actor.agencyId;
  await withAgency(database, agencyId, async (tx) => {
    const updated = await tx
      .update(assessmentLinks)
      .set({ revokedAt: new Date() })
      .where(and(eq(assessmentLinks.id, linkId), isNull(assessmentLinks.revokedAt)))
      .returning({ id: assessmentLinks.id });
    if (updated.length === 0) throw notFound("Link not found.");
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "candidate_link.revoked",
      targetType: "assessment_link",
      targetId: linkId,
    });
  });
}

// ---------------------------------------------------------------------------
// Candidate side
// ---------------------------------------------------------------------------

/** Finds the link by token, before any agency is known (see ADR 002). */
async function findLink(database: Db, token: string): Promise<{ linkId: string; agencyId: string } | null> {
  if (!looksLikeToken(token)) return null;
  const found = await database.execute<{ link_id: string; agency_id: string }>(
    sql`select link_id, agency_id from find_assessment_link(${hashToken(token)})`,
  );
  const row = found.rows[0];
  return row ? { linkId: row.link_id, agencyId: row.agency_id } : null;
}

/** Loads the link with everything the candidate pages need, inside the agency transaction. */
async function loadLink(tx: Tx, linkId: string, forUpdate: boolean) {
  const query = tx
    .select({
      link: assessmentLinks,
      assessmentClosedAt: assessments.closedAt,
      roleTitle: jobRoles.title,
      task: {
        instructions: taskTemplateVersions.instructions,
        timeLimitMinutes: taskTemplateVersions.timeLimitMinutes,
        assistantEnabled: taskTemplateVersions.assistantEnabled,
        starterCode: taskTemplateVersions.starterCode,
        starterTests: taskTemplateVersions.starterTests,
      },
      agency: {
        name: agencies.name,
        privacyContactEmail: agencies.privacyContactEmail,
        workRetentionDays: agencies.workRetentionDays,
        assessmentRetentionMonths: agencies.assessmentRetentionMonths,
      },
    })
    .from(assessmentLinks)
    .innerJoin(assessments, eq(assessments.id, assessmentLinks.assessmentId))
    .innerJoin(jobRoles, eq(jobRoles.id, assessments.jobRoleId))
    .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
    .innerJoin(agencies, eq(agencies.id, assessmentLinks.agencyId))
    .where(eq(assessmentLinks.id, linkId));
  // FOR UPDATE OF the link row only: if two requests start the same link at
  // once, the second waits and then sees it as already started.
  const [row] = forUpdate ? await query.for("update", { of: assessmentLinks }) : await query;
  return row ?? null;
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadLink>>>;

function resumeMatches(link: Loaded["link"], resumeSecret: string | null): boolean {
  return !!resumeSecret && !!link.resumeHash && timingSafeEqual(hashToken(resumeSecret), link.resumeHash);
}

export interface CandidateTask {
  sessionId: string;
  roleTitle: string;
  instructions: string;
  timeLimitMinutes: number;
  assistantEnabled: boolean;
  startedAt: Date;
  timingSignalsEnabled: boolean;
}

export type LinkView =
  | { state: "invalid" | "revoked" | "expired" | "closed" | "unavailable" | "already_started" | "completed" }
  | { state: "ready"; notice: NoticeFacts; timingSignalsPreset: boolean }
  | { state: "in_progress"; task: CandidateTask };

/**
 * What the candidate sees when opening the link.
 *
 * - Not started: the notice ("ready"), or why it cannot start.
 * - Started, in the browser that started it (resume secret matches): the
 *   task ("in_progress"). This counts as resuming and is audited.
 * - Started, anywhere else: "already_started".
 */
export async function viewCandidateLink(
  database: Db,
  token: string,
  resumeSecret: string | null,
  now = new Date(),
): Promise<LinkView> {
  const found = await findLink(database, token);
  if (!found) return { state: "invalid" };

  return withAgency(database, found.agencyId, async (tx): Promise<LinkView> => {
    const row = await loadLink(tx, found.linkId, false);
    if (!row) return { state: "invalid" };
    const { link } = row;
    if (link.revokedAt) return { state: "revoked" };

    if (!link.startedAt) {
      if (row.assessmentClosedAt) return { state: "closed" };
      if (now > link.expiresAt) return { state: "expired" };
      if (!row.agency.privacyContactEmail) return { state: "unavailable" };
      return {
        state: "ready",
        timingSignalsPreset: link.timingSignalsEnabled,
        notice: {
          agencyName: row.agency.name,
          privacyContactEmail: row.agency.privacyContactEmail,
          workRetentionDays: row.agency.workRetentionDays,
          assessmentRetentionMonths: row.agency.assessmentRetentionMonths,
          roleTitle: row.roleTitle,
          timeLimitMinutes: row.task.timeLimitMinutes,
          assistantEnabled: row.task.assistantEnabled,
        },
      };
    }

    const [session] = await tx
      .select()
      .from(assessmentSessions)
      .where(eq(assessmentSessions.sessionId, link.sessionId!));
    if (!session) return { state: "invalid" };
    if (session.endedAt) return { state: "completed" };
    if (!resumeMatches(link, resumeSecret)) return { state: "already_started" };
    if (session.deadlineAt && now.getTime() > session.deadlineAt.getTime() + DEADLINE_GRACE_SECONDS * 1000) {
      // Time ran out while the candidate was away: end it now and submit the saved work.
      await endSession(tx, session.sessionId, session.agencyId, "time_expired", session.deadlineAt);
      return { state: "completed" };
    }

    await recordAudit(tx, {
      actor: { kind: "candidate" },
      agencyId: link.agencyId,
      action: "candidate_link.resumed",
      targetType: "assessment_session",
      targetId: session.sessionId,
    });
    return {
      state: "in_progress",
      task: {
        sessionId: session.sessionId,
        roleTitle: row.roleTitle,
        instructions: row.task.instructions,
        timeLimitMinutes: row.task.timeLimitMinutes,
        assistantEnabled: row.task.assistantEnabled,
        startedAt: session.startedAt!,
        timingSignalsEnabled: session.timingSignalsEnabled,
      },
    };
  });
}

export const startInput = z.object({
  acknowledged: z.literal(true, { error: "Please confirm you have read the notice." }),
  noticeVersion: z.string().max(40),
  timingSignalsEnabled: z.boolean(),
});

export type StartResult =
  | { status: "started"; sessionId: string; resumeSecret: string }
  | {
      status: "invalid" | "revoked" | "expired" | "closed" | "unavailable" | "already_started" | "notice_changed";
    };

/**
 * Starts the session after the candidate has read the notice. Records the
 * notice version and when it was acknowledged. Timing signals are off if
 * either the recruiter or the candidate switched them off.
 */
export async function startCandidateSession(
  database: Db,
  token: string,
  input: unknown,
  now = new Date(),
): Promise<StartResult> {
  const parsed = startInput.safeParse(input);
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "Invalid input.");
  // The notice changed between showing it and the candidate pressing start.
  if (parsed.data.noticeVersion !== NOTICE_VERSION) return { status: "notice_changed" };

  const found = await findLink(database, token);
  if (!found) return { status: "invalid" };

  return withAgency(database, found.agencyId, async (tx): Promise<StartResult> => {
    const row = await loadLink(tx, found.linkId, true);
    if (!row) return { status: "invalid" };
    const { link } = row;
    if (link.revokedAt) return { status: "revoked" };
    if (link.startedAt) return { status: "already_started" };
    if (row.assessmentClosedAt) return { status: "closed" };
    if (now > link.expiresAt) return { status: "expired" };
    if (!row.agency.privacyContactEmail) return { status: "unavailable" };

    const timingSignalsEnabled = link.timingSignalsEnabled && parsed.data.timingSignalsEnabled;
    const [session] = await tx
      .insert(assessmentSessions)
      .values({
        agencyId: link.agencyId,
        candidateRef: link.candidateRef,
        assessmentId: link.assessmentId,
        startedAt: now,
        deadlineAt: new Date(now.getTime() + row.task.timeLimitMinutes * 60_000),
        noticeVersion: NOTICE_VERSION,
        noticeAcknowledgedAt: now,
        timingSignalsEnabled,
      })
      .returning({ sessionId: assessmentSessions.sessionId });
    if (!session) throw new Error("Insert returned no row");
    await writeStarterFiles(tx, session.sessionId, link.agencyId, row.task);

    const resumeSecret = newToken();
    await tx
      .update(assessmentLinks)
      .set({ startedAt: now, sessionId: session.sessionId, resumeHash: hashToken(resumeSecret) })
      .where(eq(assessmentLinks.id, link.id));
    await recordAudit(tx, {
      actor: { kind: "candidate" },
      agencyId: link.agencyId,
      action: "candidate_link.started",
      targetType: "assessment_session",
      targetId: session.sessionId,
      metadata: { noticeVersion: NOTICE_VERSION, timingSignalsEnabled },
    });
    return { status: "started", sessionId: session.sessionId, resumeSecret };
  });
}
