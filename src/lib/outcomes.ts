import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { z } from "zod";
import { type Tx, withAgency, withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import {
  agencies,
  assessments,
  assessmentSessions,
  jobRoles,
  OUTCOME_CHECKPOINTS,
  OUTCOME_REASONS,
  OUTCOME_RESULTS,
  type OutcomeCheckpoint,
  type OutcomeReason,
  type OutcomeResult,
  outcomePrompts,
  placementCorrections,
  placementOutcomes,
  placements,
  users,
} from "@/db/schema";
import { type AuditActor, recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { env } from "./env";
import { forbidden, invalid, notFound } from "./errors";
import { parse, requireAgency, userActor } from "./guards";
import { logError } from "./log";
import { addDays, daysBetween, formatDay, isIsoDate, londonToday } from "./london";
import { checkpointLabel, RESULT_DEFINITIONS, RESULT_LABELS } from "./outcome-wording";
import { can } from "./permissions";
import { hashToken, newToken } from "./tokens";

/**
 * The outcome loop (ADR 009). A recruiter records that a candidate was
 * placed; at day 30 (if the agency asks for it) and at the end of the
 * rebate window, StickHire emails the recruiter one question: did the
 * hire stay? Outcomes never change any score.
 *
 * All dates are London calendar dates (src/lib/london.ts).
 */

/** How long an outcome email's link works. */
export const PROMPT_LINK_DAYS = 30;
/** An unanswered outcome email is sent once more after this many days. */
export const REMINDER_AFTER_DAYS = 7;

type Placement = typeof placements.$inferSelect;

/**
 * Placements with the dates in use: a placement is never edited, so a
 * corrected start date lives in placement_corrections and the latest
 * correction wins (the same rule as the placement_dates view in SQL).
 */
async function withCurrentDates(tx: Tx, rows: Placement[]): Promise<Placement[]> {
  if (rows.length === 0) return rows;
  const corrections = await tx
    .select()
    .from(placementCorrections)
    .where(
      inArray(
        placementCorrections.placementId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(desc(placementCorrections.createdAt), desc(placementCorrections.id));
  return rows.map((r) => {
    const latest = corrections.find((c) => c.placementId === r.id);
    return latest
      ? {
          ...r,
          startDate: latest.startDate,
          windowEndDate: latest.windowEndDate,
        }
      : r;
  });
}

async function currentPlacement(tx: Tx, placementId: string): Promise<Placement | null> {
  const rows = await tx.select().from(placements).where(eq(placements.id, placementId));
  const [p] = await withCurrentDates(tx, rows);
  return p ?? null;
}

// ---------------------------------------------------------------------------
// Recording a placement
// ---------------------------------------------------------------------------

export const placementInput = z.object({
  startDate: z.string().trim().refine(isIsoDate, "Enter the start date."),
});

function checkStartDate(startDate: string, now: Date) {
  const today = londonToday(now);
  if (daysBetween(today, startDate) > 180) throw invalid("The start date can be at most 180 days from today.");
  if (daysBetween(startDate, today) > 365) throw invalid("The start date can be at most a year ago.");
}

/**
 * Records that a finished candidate was placed. The agency's current
 * rebate window and day-30 choice are copied onto the placement, so later
 * changes to the settings do not alter it.
 */
export async function recordPlacement(
  database: Db,
  actor: CurrentUser,
  sessionId: string,
  input: unknown,
  now = new Date(),
) {
  const a = requireAgency(actor, "outcomes.record");
  parse(z.uuid(), sessionId);
  const { startDate } = parse(placementInput, input);
  checkStartDate(startDate, now);

  return withAgency(database, a.agencyId, async (tx) => {
    const [session] = await tx.select().from(assessmentSessions).where(eq(assessmentSessions.sessionId, sessionId));
    if (!session) throw notFound("Candidate not found.");
    if (!session.endedAt) throw invalid("This assessment has not finished yet.");
    const [existing] = await tx
      .select({ id: placements.id })
      .from(placements)
      .where(eq(placements.sessionId, sessionId));
    if (existing) throw invalid("A placement is already recorded for this candidate.");
    const [agency] = await tx
      .select({
        rebateWindowDays: agencies.rebateWindowDays,
        day30Prompts: agencies.day30Prompts,
      })
      .from(agencies)
      .where(eq(agencies.id, a.agencyId));
    if (!agency) throw new Error("Agency not found");

    const [placement] = await tx
      .insert(placements)
      .values({
        agencyId: a.agencyId,
        sessionId,
        startDate,
        rebateWindowDays: agency.rebateWindowDays,
        day30Prompt: agency.day30Prompts,
        windowEndDate: addDays(startDate, agency.rebateWindowDays),
        recordedBy: a.id,
      })
      .returning();
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "placement.recorded",
      targetType: "placement",
      targetId: placement!.id,
      metadata: { rebateWindowDays: agency.rebateWindowDays },
    });
    return placement!;
  });
}

/**
 * Corrects a placement's start date. Adds a correction (the placement row
 * is never edited); the window end moves with it and the window length
 * stays as recorded. Checkpoints whose date moves are asked about again
 * on their new date. Outcomes already recorded are kept as they are.
 */
export async function correctStartDate(
  database: Db,
  actor: CurrentUser,
  placementId: string,
  input: unknown,
  now = new Date(),
) {
  const a = requireAgency(actor, "outcomes.record");
  parse(z.uuid(), placementId);
  const { startDate } = parse(placementInput, input);
  checkStartDate(startDate, now);
  return withAgency(database, a.agencyId, async (tx) => {
    const p = await currentPlacement(tx, placementId);
    if (!p) throw notFound("Placement not found.");
    if (p.startDate === startDate) throw invalid("That is already the start date.");
    await tx.insert(placementCorrections).values({
      agencyId: a.agencyId,
      placementId,
      startDate,
      windowEndDate: addDays(startDate, p.rebateWindowDays),
      correctedBy: a.id,
    });
    // No dates in the audit entry: the audit log outlives the placement.
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "placement.start_date_corrected",
      targetType: "placement",
      targetId: placementId,
    });
  });
}

// ---------------------------------------------------------------------------
// Recording an outcome
// ---------------------------------------------------------------------------

/** The checkpoints this placement is asked about. */
export function checkpointsFor(p: Pick<Placement, "day30Prompt" | "rebateWindowDays">): OutcomeCheckpoint[] {
  return p.day30Prompt && p.rebateWindowDays > 30 ? ["DAY30", "WINDOW_END"] : ["WINDOW_END"];
}

export function dueDate(p: Pick<Placement, "startDate" | "windowEndDate">, checkpoint: OutcomeCheckpoint): string {
  return checkpoint === "DAY30" ? addDays(p.startDate, 30) : p.windowEndDate;
}

export const outcomeInput = z
  .object({
    checkpoint: z.enum(OUTCOME_CHECKPOINTS, "Choose a checkpoint."),
    result: z.enum(OUTCOME_RESULTS, "Choose stayed, left or rebate."),
    reason: z.enum(OUTCOME_REASONS, "Choose a reason from the list.").optional(),
  })
  .refine((v) => v.result === "STAYED" || v.reason !== undefined, {
    message: "Choose a reason from the list.",
    path: ["reason"],
  })
  .refine((v) => v.result !== "STAYED" || v.reason === undefined, {
    message: "A reason is only given when the person left.",
    path: ["reason"],
  });

export type OutcomeInput = z.infer<typeof outcomeInput>;

/** The rules every outcome must meet, whether it comes from the app or an email link. */
function checkOutcome(p: Placement, v: OutcomeInput, today: string) {
  if (!checkpointsFor(p).includes(v.checkpoint)) throw invalid("This placement is not asked about that checkpoint.");
  if (today < p.startDate)
    throw invalid(`The placement starts on ${formatDay(p.startDate)}. Record an outcome after that.`);
  const due = dueDate(p, v.checkpoint);
  if (v.result === "STAYED" && today < due) {
    throw invalid(
      `"Stayed" can be recorded from ${formatDay(due)}. If the person has already left, choose "Left" or "Rebate".`,
    );
  }
}

async function insertOutcome(
  tx: Tx,
  p: Placement,
  v: OutcomeInput,
  by: { userId: string; source: "app" | "email_link"; actor: AuditActor },
  now: Date,
) {
  const [row] = await tx
    .insert(placementOutcomes)
    .values({
      sessionId: p.sessionId,
      agencyId: p.agencyId,
      placementId: p.id,
      checkpoint: v.checkpoint,
      result: v.result,
      reasonCategory: v.reason ?? null,
      recordedBy: by.userId,
      source: by.source,
      reportedAt: now,
    })
    .returning({ id: placementOutcomes.outcomeId });
  await recordAudit(tx, {
    actor: by.actor,
    agencyId: p.agencyId,
    action: "placement_outcome.recorded",
    targetType: "placement",
    targetId: p.id,
    // No result or reason here: the audit log outlives the 12-month
    // deletion of outcomes, so it must not keep a copy of them.
    metadata: {
      via: by.source === "email_link" ? "email link" : "signed in",
      checkpoint: v.checkpoint,
    },
  });
  return row!.id;
}

/** Records or corrects an outcome while signed in. A correction adds a row; the latest counts. */
export async function recordOutcome(
  database: Db,
  actor: CurrentUser,
  placementId: string,
  input: unknown,
  now = new Date(),
) {
  const a = requireAgency(actor, "outcomes.record");
  parse(z.uuid(), placementId);
  const v = parse(outcomeInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const p = await currentPlacement(tx, placementId);
    if (!p) throw notFound("Placement not found.");
    checkOutcome(p, v, londonToday(now));
    return insertOutcome(tx, p, v, { userId: a.id, source: "app", actor: userActor(a) }, now);
  });
}

// ---------------------------------------------------------------------------
// The outcome email link: GET shows buttons, only a button press records
// ---------------------------------------------------------------------------

export interface OutcomeLinkView {
  status: "open" | "answered" | "expired";
  roleTitle: string;
  candidateRef: string;
  startDate: string;
  checkpoint: OutcomeCheckpoint;
  checkpointLabel: string;
  dueDate: string;
}

async function findPrompt(database: Db, token: string) {
  if (token.length < 20 || token.length > 100) return null;
  const found = await database.execute<{
    prompt_id: string;
    agency_id: string;
  }>(sql`select prompt_id, agency_id from find_outcome_prompt(${hashToken(token)})`);
  return found.rows[0] ?? null;
}

async function loadPrompt(tx: Tx, promptId: string) {
  const [row] = await tx
    .select({
      prompt: outcomePrompts,
      placement: placements,
      candidateRef: assessmentSessions.candidateRef,
      roleTitle: jobRoles.title,
    })
    .from(outcomePrompts)
    .innerJoin(placements, eq(placements.id, outcomePrompts.placementId))
    .innerJoin(assessmentSessions, eq(assessmentSessions.sessionId, placements.sessionId))
    .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
    .innerJoin(jobRoles, eq(jobRoles.id, assessments.jobRoleId))
    .where(eq(outcomePrompts.id, promptId));
  if (!row) return null;
  const [placement] = await withCurrentDates(tx, [row.placement]);
  row.placement = placement!;
  const answered = await tx
    .select({ id: placementOutcomes.outcomeId })
    .from(placementOutcomes)
    .where(
      and(eq(placementOutcomes.placementId, row.placement.id), eq(placementOutcomes.checkpoint, row.prompt.checkpoint)),
    )
    .limit(1);
  return { ...row, answered: answered.length > 0 };
}

function linkStatus(row: NonNullable<Awaited<ReturnType<typeof loadPrompt>>>, now: Date): OutcomeLinkView["status"] {
  if (row.answered) return "answered";
  if (now > row.prompt.expiresAt) return "expired";
  return "open";
}

/**
 * What the outcome email's link shows. Read-only: opening the link (a GET,
 * which email scanners do on their own) never records anything.
 */
export async function viewOutcomeLink(database: Db, token: string, now = new Date()): Promise<OutcomeLinkView | null> {
  const match = await findPrompt(database, token);
  if (!match) return null;
  return withAgency(database, match.agency_id, async (tx) => {
    const row = await loadPrompt(tx, match.prompt_id);
    if (!row) return null;
    const checkpoint = row.prompt.checkpoint as OutcomeCheckpoint;
    return {
      status: linkStatus(row, now),
      roleTitle: row.roleTitle,
      candidateRef: row.candidateRef,
      startDate: row.placement.startDate,
      checkpoint,
      checkpointLabel: checkpointLabel(checkpoint, row.placement.rebateWindowDays),
      dueDate: dueDate(row.placement, checkpoint),
    };
  });
}

export const linkOutcomeInput = z.object({
  result: z.enum(OUTCOME_RESULTS, "Choose stayed, left or rebate."),
  reason: z.enum(OUTCOME_REASONS, "Choose a reason from the list.").optional(),
});

/**
 * Records the outcome chosen on the email link's page (a button press, a
 * POST). Works once per checkpoint: changing an answer needs sign-in.
 * Recorded as the person the email was sent to, "via email link".
 */
export async function recordOutcomeByLink(database: Db, token: string, input: unknown, now = new Date()) {
  const match = await findPrompt(database, token);
  if (!match) throw notFound("This link is not valid.");
  return withAgency(database, match.agency_id, async (tx) => {
    const row = await loadPrompt(tx, match.prompt_id);
    if (!row) throw notFound("This link is not valid.");
    const status = linkStatus(row, now);
    if (status === "answered")
      throw invalid("An outcome is already recorded for this checkpoint. To change it, sign in to StickHire.");
    if (status === "expired") throw invalid("This link has expired. Sign in to StickHire to record the outcome.");
    const [recipient] = await tx.select().from(users).where(eq(users.id, row.prompt.recipientUserId));
    if (!recipient || recipient.deactivatedAt || !recipient.agencyId || !can(recipient.role, "outcomes.record"))
      throw forbidden();

    const v = parse(outcomeInput, {
      ...(input as object),
      checkpoint: row.prompt.checkpoint,
    });
    checkOutcome(row.placement, v, londonToday(now));
    return insertOutcome(
      tx,
      row.placement,
      v,
      {
        userId: recipient.id,
        source: "email_link",
        actor: { kind: "user", userId: recipient.id, role: recipient.role },
      },
      now,
    );
  });
}

// ---------------------------------------------------------------------------
// Sending outcome emails (the worker, daily)
// ---------------------------------------------------------------------------

export interface OutcomeEmail {
  to: string;
  subject: string;
  text: string;
}
export type Mailer = (email: OutcomeEmail) => Promise<void>;

export function smtpMailer(): Mailer {
  const transport = nodemailer.createTransport(env().EMAIL_SERVER);
  return async (email) => {
    await transport.sendMail({ from: env().EMAIL_FROM, ...email });
  };
}

/**
 * The email. No candidate name (StickHire never holds one): the role, the
 * pseudonymous candidate reference and the start date are enough for the
 * recruiter to look the person up in their own records.
 */
export function outcomeEmail(f: {
  to: string;
  link: string;
  roleTitle: string;
  candidateRef: string;
  startDate: string;
  checkpoint: OutcomeCheckpoint;
  windowDays: number;
  reminder: boolean;
  expiresOn: string;
}): OutcomeEmail {
  const when = checkpointLabel(f.checkpoint, f.windowDays);
  return {
    to: f.to,
    subject: `${f.reminder ? "Reminder: " : ""}Did the placement last? ${f.roleTitle}`,
    text: [
      `StickHire would like to know how a placement is going (${when.toLowerCase()}).`,
      "",
      `Role: ${f.roleTitle}`,
      `Candidate reference: ${f.candidateRef}`,
      `Start date: ${formatDay(f.startDate)}`,
      "",
      "Open this link and choose an answer:",
      f.link,
      "",
      ...(Object.keys(RESULT_LABELS) as OutcomeResult[]).map((r) => `${RESULT_LABELS[r]}: ${RESULT_DEFINITIONS[r]}`),
      "",
      `The link works until ${formatDay(f.expiresOn)}, for one answer. To change an answer later, sign in to StickHire.`,
      "The outcome does not change the candidate's scores.",
    ].join("\n"),
  };
}

/** The person to ask: whoever recorded the placement, or the longest-standing agency admin if they have left. */
async function recipientFor(tx: Tx, p: Placement) {
  const [recorder] = await tx.select().from(users).where(eq(users.id, p.recordedBy));
  if (recorder && !recorder.deactivatedAt && can(recorder.role, "outcomes.record")) return recorder;
  const [admin] = await tx
    .select()
    .from(users)
    .where(and(eq(users.agencyId, p.agencyId), eq(users.role, "agency_admin"), sql`deactivated_at IS NULL`))
    .orderBy(asc(users.createdAt))
    .limit(1);
  return admin ?? null;
}

/**
 * Sends every outcome email that is due today (London), in any agency.
 * Each email is sent inside the transaction that records it: if sending
 * fails, nothing is recorded and it is tried again the next day.
 */
export async function sendDueOutcomePrompts(
  database: Db,
  { mailer, baseUrl }: { mailer: Mailer; baseUrl: string },
  now = new Date(),
): Promise<number> {
  const today = londonToday(now);
  const due = await database.execute<{
    placement_id: string;
    agency_id: string;
    checkpoint: OutcomeCheckpoint;
    kind: "first" | "reminder";
  }>(sql`select placement_id, agency_id, checkpoint, kind from due_outcome_prompts(${today}::date)`);
  let sent = 0;
  for (const d of due.rows) {
    try {
      const done = await withAgency(database, d.agency_id, async (tx) => {
        const p = await currentPlacement(tx, d.placement_id);
        if (!p) return false;
        const recipient = await recipientFor(tx, p);
        if (!recipient) return false;
        const [info] = await tx
          .select({
            candidateRef: assessmentSessions.candidateRef,
            roleTitle: jobRoles.title,
          })
          .from(assessmentSessions)
          .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
          .innerJoin(jobRoles, eq(jobRoles.id, assessments.jobRoleId))
          .where(eq(assessmentSessions.sessionId, p.sessionId));
        if (!info) return false;

        const token = newToken();
        const expiresAt = new Date(now.getTime() + PROMPT_LINK_DAYS * 86_400_000);
        const [prompt] = await tx
          .insert(outcomePrompts)
          .values({
            agencyId: p.agencyId,
            placementId: p.id,
            checkpoint: d.checkpoint,
            kind: d.kind,
            dueDate: dueDate(p, d.checkpoint),
            recipientUserId: recipient.id,
            tokenHash: hashToken(token),
            sentAt: now,
            expiresAt,
          })
          .onConflictDoNothing()
          .returning({ id: outcomePrompts.id });
        if (!prompt) return false;
        await recordAudit(tx, {
          actor: { kind: "system" },
          agencyId: p.agencyId,
          action: "outcome_prompt.sent",
          targetType: "placement",
          targetId: p.id,
          metadata: { checkpoint: d.checkpoint, kind: d.kind },
        });
        await mailer(
          outcomeEmail({
            to: recipient.email,
            link: new URL(`/o/${token}`, baseUrl).toString(),
            roleTitle: info.roleTitle,
            candidateRef: info.candidateRef,
            startDate: p.startDate,
            checkpoint: d.checkpoint,
            windowDays: p.rebateWindowDays,
            reminder: d.kind === "reminder",
            expiresOn: londonToday(expiresAt),
          }),
        );
        return true;
      });
      if (done) sent++;
    } catch (err) {
      // Tried again tomorrow. The email record was rolled back with the failure.
      logError("outcome_email.failed", err, { placementId: d.placement_id });
    }
  }
  return sent;
}

// ---------------------------------------------------------------------------
// The outcomes page
// ---------------------------------------------------------------------------

export interface OutcomeView {
  result: OutcomeResult;
  reason: OutcomeReason | null;
  source: "app" | "email_link";
  recordedBy: string;
  at: Date;
}

export interface CheckpointView {
  checkpoint: OutcomeCheckpoint;
  label: string;
  dueDate: string;
  /** Newest first; the first is the current answer. */
  history: OutcomeView[];
  emailed: boolean;
}

export interface PlacementView {
  id: string;
  sessionId: string;
  candidateRef: string;
  roleTitle: string;
  startDate: string;
  rebateWindowDays: number;
  windowEndDate: string;
  /** The start date first recorded, before any correction. */
  recordedStartDate: string;
  /** Start-date corrections, newest first (who, when, and the date they set). */
  corrections: { startDate: string; correctedBy: string; at: Date }[];
  checkpoints: CheckpointView[];
}

/** "Reports given": of the checkpoints the agency was emailed about, how many have an answer. */
export interface ReportsGiven {
  requested: number;
  given: number;
}

export async function placementViews(tx: Tx, where: { sessionId?: string } = {}): Promise<PlacementView[]> {
  const rows = await tx
    .select({
      placement: placements,
      candidateRef: assessmentSessions.candidateRef,
      roleTitle: jobRoles.title,
    })
    .from(placements)
    .innerJoin(assessmentSessions, eq(assessmentSessions.sessionId, placements.sessionId))
    .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
    .innerJoin(jobRoles, eq(jobRoles.id, assessments.jobRoleId))
    .where(where.sessionId ? eq(placements.sessionId, where.sessionId) : undefined)
    .orderBy(asc(placements.createdAt));
  if (rows.length === 0) return [];
  const current = await withCurrentDates(
    tx,
    rows.map((r) => r.placement),
  );
  const ids = rows.map((r) => r.placement.id);
  const corrections = await tx
    .select({
      placementId: placementCorrections.placementId,
      startDate: placementCorrections.startDate,
      correctedBy: users.email,
      at: placementCorrections.createdAt,
    })
    .from(placementCorrections)
    .innerJoin(users, eq(users.id, placementCorrections.correctedBy))
    .where(inArray(placementCorrections.placementId, ids))
    .orderBy(desc(placementCorrections.createdAt), desc(placementCorrections.id));
  const outcomes = await tx
    .select({
      placementId: placementOutcomes.placementId,
      checkpoint: placementOutcomes.checkpoint,
      result: placementOutcomes.result,
      reason: placementOutcomes.reasonCategory,
      source: placementOutcomes.source,
      recordedBy: users.email,
      at: placementOutcomes.reportedAt,
    })
    .from(placementOutcomes)
    .innerJoin(users, eq(users.id, placementOutcomes.recordedBy))
    .where(inArray(placementOutcomes.placementId, ids))
    .orderBy(desc(placementOutcomes.reportedAt), desc(placementOutcomes.outcomeId));
  const prompts = await tx
    .select({
      placementId: outcomePrompts.placementId,
      checkpoint: outcomePrompts.checkpoint,
      dueDate: outcomePrompts.dueDate,
    })
    .from(outcomePrompts)
    .where(inArray(outcomePrompts.placementId, ids));

  const views = rows.map(({ candidateRef, roleTitle }, i) => {
    const p = current[i]!;
    return {
      id: p.id,
      sessionId: p.sessionId,
      candidateRef,
      roleTitle,
      startDate: p.startDate,
      rebateWindowDays: p.rebateWindowDays,
      windowEndDate: p.windowEndDate,
      recordedStartDate: rows[i]!.placement.startDate,
      corrections: corrections
        .filter((c) => c.placementId === p.id)
        .map(({ startDate, correctedBy, at }) => ({
          startDate,
          correctedBy,
          at,
        })),
      checkpoints: checkpointsFor(p).map((c) => ({
        checkpoint: c,
        label: checkpointLabel(c, p.rebateWindowDays),
        dueDate: dueDate(p, c),
        history: outcomes
          .filter((o) => o.placementId === p.id && o.checkpoint === c)
          .map((o) => ({
            result: o.result as OutcomeResult,
            reason: o.reason as OutcomeReason | null,
            source: o.source as "app" | "email_link",
            recordedBy: o.recordedBy,
            at: o.at,
          })),
        emailed: prompts.some((q) => q.placementId === p.id && q.checkpoint === c && q.dueDate === dueDate(p, c)),
      })),
    };
  });
  return views.sort((x, y) => x.windowEndDate.localeCompare(y.windowEndDate));
}

export function reportsGiven(list: PlacementView[]): ReportsGiven {
  const asked = list.flatMap((p) => p.checkpoints.filter((c) => c.emailed));
  return {
    requested: asked.length,
    given: asked.filter((c) => c.history.length > 0).length,
  };
}

/** Every placement in the agency, with its outcomes, and the agency's "reports given". */
export async function listPlacements(database: Db, actor: CurrentUser) {
  const a = requireAgency(actor, "outcomes.record");
  return withAgency(database, a.agencyId, async (tx) => {
    const list = await placementViews(tx);
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "outcomes.viewed",
    });
    return { placements: list, reportsGiven: reportsGiven(list) };
  });
}

/** "Reports given" for every agency, as counts only. StickHire staff. */
export async function reportsGivenByAgency(database: Db, actor: CurrentUser) {
  if (!can(actor.role, "outcomes.reports_given_all")) throw forbidden();
  return withoutAgency(database, async (tx) => {
    const res = await tx.execute<{
      agency_id: string;
      agency_name: string;
      requested: string;
      given: string;
    }>(sql`select agency_id, agency_name, requested, given from outcome_reports_given()`);
    await recordAudit(tx, {
      actor: userActor(actor),
      agencyId: null,
      action: "outcomes.reports_given_viewed",
    });
    return res.rows.map((r) => ({
      agencyId: r.agency_id,
      agencyName: r.agency_name,
      requested: Number(r.requested),
      given: Number(r.given),
    }));
  });
}
