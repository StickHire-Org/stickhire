import { timingSafeEqual } from "node:crypto";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { type Tx, withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import {
  AREAS,
  assessmentLinks,
  assessments,
  assessmentSessions,
  assistantMessages,
  codeRuns,
  FOCUS_STATES,
  KEY_CATEGORIES,
  type Language,
  taskTemplateVersions,
  telemetryEvents,
  type WORK_FILES,
  workFiles,
} from "@/db/schema";
import { type AssistantProvider, assistantProvider } from "./assistant/provider";
import { recordAudit } from "./audit";
import { storeSessionFeatures } from "./scoring/store";
import { hashToken } from "./tokens";
import { invalid } from "./errors";
import { parse } from "./guards";

/**
 * Everything a candidate does inside a started session: autosave, browser
 * telemetry, test runs, the assistant, and submitting.
 *
 * Every call goes through withCandidateSession(), which checks the link
 * and the resume secret, and ends the session if its time is up. All work
 * then runs inside the agency's row-level security context.
 */

/** Saves and submissions arriving up to this long after the deadline still count (network delay). */
export const DEADLINE_GRACE_SECONDS = 30;
export const MAX_CODE_CHARS = 50_000;
export const MAX_RUNS_PER_SESSION = 60;
export const MAX_ASSISTANT_PROMPTS = 50;
export const MAX_PROMPT_CHARS = 4_000;
export const MAX_EVENTS_PER_BATCH = 500;
export const MAX_EVENTS_PER_SESSION = 50_000;

type Session = typeof assessmentSessions.$inferSelect;
type WorkFile = (typeof WORK_FILES)[number];

export interface TaskContext {
  language: Language;
  instructions: string;
  timeLimitMinutes: number;
  assistantEnabled: boolean;
  starterCode: string;
  starterTests: string;
}

interface CandidateContext {
  tx: Tx;
  session: Session & { deadlineAt: Date; startedAt: Date };
  task: TaskContext;
  agencyId: string;
  now: Date;
}

export type CandidateResult<T> = { ok: true; value: T } | { ok: false; reason: "unauthorized" | "ended" };

export async function withCandidateSession<T>(
  database: Db,
  token: string,
  resumeSecret: string | null,
  fn: (ctx: CandidateContext) => Promise<T>,
  now = new Date(),
): Promise<CandidateResult<T>> {
  if (!resumeSecret || token.length < 20 || token.length > 100) return { ok: false, reason: "unauthorized" };
  const found = await database.execute<{ link_id: string; agency_id: string }>(
    sql`select link_id, agency_id from find_assessment_link(${hashToken(token)})`,
  );
  const match = found.rows[0];
  if (!match) return { ok: false, reason: "unauthorized" };

  return withAgency(database, match.agency_id, async (tx): Promise<CandidateResult<T>> => {
    const [row] = await tx
      .select({ link: assessmentLinks, session: assessmentSessions, task: taskTemplateVersions })
      .from(assessmentLinks)
      .innerJoin(assessmentSessions, eq(assessmentSessions.sessionId, assessmentLinks.sessionId))
      .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
      .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
      .where(eq(assessmentLinks.id, match.link_id))
      // Serialises requests for one session, so a submit and a save cannot interleave.
      .for("update", { of: assessmentSessions });
    if (!row || row.link.revokedAt || !row.link.resumeHash) return { ok: false, reason: "unauthorized" };
    if (!timingSafeEqual(hashToken(resumeSecret), row.link.resumeHash)) return { ok: false, reason: "unauthorized" };

    const { session } = row;
    if (!session.startedAt || !session.deadlineAt) return { ok: false, reason: "unauthorized" };
    if (session.endedAt) return { ok: false, reason: "ended" };
    if (now.getTime() > session.deadlineAt.getTime() + DEADLINE_GRACE_SECONDS * 1000) {
      await endSession(tx, session.sessionId, session.agencyId, "time_expired", session.deadlineAt);
      return { ok: false, reason: "ended" };
    }

    const value = await fn({
      tx,
      session: session as CandidateContext["session"],
      agencyId: session.agencyId,
      now,
      task: {
        language: row.task.language,
        instructions: row.task.instructions,
        timeLimitMinutes: row.task.timeLimitMinutes,
        assistantEnabled: row.task.assistantEnabled,
        starterCode: row.task.starterCode,
        starterTests: row.task.starterTests,
      },
    });
    return { ok: true, value };
  });
}

// ---------------------------------------------------------------------------
// Ending a session
// ---------------------------------------------------------------------------

/**
 * Ends the session, records why, and queues the hidden tests against the
 * saved solution. Shared by Submit, the lazy end on a late request, and the
 * worker's every-minute sweep (which ends the session in SQL first).
 */
export async function endSession(
  tx: Tx,
  sessionId: string,
  agencyId: string,
  reason: "submitted" | "time_expired",
  endedAt: Date,
): Promise<void> {
  await tx
    .update(assessmentSessions)
    .set({ endedAt, endReason: reason })
    .where(and(eq(assessmentSessions.sessionId, sessionId), sql`ended_at IS NULL`));
  await afterSessionEnded(tx, sessionId, agencyId, reason);
}

/**
 * Queues the submission run and writes the audit entry for an ended
 * session. With no hidden tests to wait for, the scoring features are
 * worked out straight away; otherwise the worker does it after the run.
 */
export async function afterSessionEnded(
  tx: Tx,
  sessionId: string,
  agencyId: string,
  reason: "submitted" | "time_expired",
): Promise<void> {
  const runId = await queueSubmissionRun(tx, sessionId, agencyId);
  if (!runId) await storeSessionFeatures(tx, sessionId, agencyId, { status: "none" });
  await recordAudit(tx, {
    actor: reason === "submitted" ? { kind: "candidate" } : { kind: "system" },
    agencyId,
    action: reason === "submitted" ? "session.submitted" : "session.time_expired",
    targetType: "assessment_session",
    targetId: sessionId,
  });
}

/** Queues the hidden tests against the last saved solution, if the task has hidden tests. */
async function queueSubmissionRun(tx: Tx, sessionId: string, agencyId: string): Promise<string | null> {
  const [task] = await tx
    .select({ hiddenTests: taskTemplateVersions.hiddenTests })
    .from(assessmentSessions)
    .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
    .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
    .where(eq(assessmentSessions.sessionId, sessionId));
  if (!task?.hiddenTests.trim()) return null;
  const files = await tx.select().from(workFiles).where(eq(workFiles.sessionId, sessionId));
  const solution = files.find((f) => f.file === "solution")?.content ?? "";
  const [run] = await tx
    .insert(codeRuns)
    .values({ sessionId, agencyId, kind: "submission", solution, tests: task.hiddenTests })
    .returning({ id: codeRuns.id });
  return run?.id ?? null;
}

// ---------------------------------------------------------------------------
// Work files
// ---------------------------------------------------------------------------

export const MAX_NOTES_CHARS = 10_000;
const code = z.string().max(MAX_CODE_CHARS, `Code is limited to ${MAX_CODE_CHARS} characters per file.`);
/**
 * Notes are optional so a page opened before Phase 4 can still save its
 * code; a save without notes leaves the saved notes as they are.
 */
export const workInput = z.object({
  solution: code,
  tests: code,
  notes: z.string().max(MAX_NOTES_CHARS, `Notes are limited to ${MAX_NOTES_CHARS} characters.`).optional(),
});

async function saveFiles(ctx: CandidateContext, input: z.infer<typeof workInput>): Promise<void> {
  const { notes, ...code } = input;
  const files: [WorkFile, string][] = Object.entries(code) as [WorkFile, string][];
  if (notes !== undefined) files.push(["notes", notes]);
  for (const [file, content] of files) {
    await ctx.tx
      .insert(workFiles)
      .values({ sessionId: ctx.session.sessionId, agencyId: ctx.agencyId, file, content, updatedAt: ctx.now })
      .onConflictDoUpdate({ target: [workFiles.sessionId, workFiles.file], set: { content, updatedAt: ctx.now } });
  }
}

/** Writes the starter files when a session starts. */
export async function writeStarterFiles(tx: Tx, sessionId: string, agencyId: string, task: { starterCode: string; starterTests: string }) {
  await tx.insert(workFiles).values([
    { sessionId, agencyId, file: "solution", content: task.starterCode },
    { sessionId, agencyId, file: "tests", content: task.starterTests },
    { sessionId, agencyId, file: "notes", content: "" },
  ]);
}

export async function saveWork(database: Db, token: string, secret: string | null, input: unknown, now?: Date) {
  const files = parse(workInput, input);
  return withCandidateSession(database, token, secret, (ctx) => saveFiles(ctx, files), now);
}

// ---------------------------------------------------------------------------
// Browser telemetry: timing and counts only
// ---------------------------------------------------------------------------

const t = z.number().int().positive();
const area = z.enum(AREAS);
export const telemetryEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("KEY"),
    t,
    cat: z.enum(KEY_CATEGORIES),
    dwellMs: z.number().int().min(0).max(60_000),
    flightMs: z.number().int().min(0).max(3_600_000).nullable(),
    area,
  }).strict(),
  z.object({ type: z.literal("PASTE"), t, size: z.number().int().min(0).max(10_000_000), area }).strict(),
  z.object({ type: z.literal("FOCUS"), t, state: z.enum(FOCUS_STATES) }).strict(),
]);
// strict() on every event and on the batch: any extra field, such as a key
// value or pasted text, is rejected outright rather than silently dropped.
export const telemetryBatch = z.object({ events: z.array(telemetryEvent).max(MAX_EVENTS_PER_BATCH) }).strict();

/**
 * Stores a batch of browser events. Events are dropped when timing signals
 * are switched off for the session, when their timestamp is outside the
 * session, or when the session has reached its event cap.
 */
export async function recordTelemetry(database: Db, token: string, secret: string | null, input: unknown, now?: Date) {
  const { events } = parse(telemetryBatch, input);
  return withCandidateSession(
    database,
    token,
    secret,
    async (ctx) => {
      if (!ctx.session.timingSignalsEnabled) return { accepted: 0 };
      const earliest = ctx.session.startedAt.getTime() - 60_000;
      const latest = ctx.now.getTime() + 60_000;
      const inWindow = events.filter((e) => e.t >= earliest && e.t <= latest);

      const [{ n } = { n: 0 }] = await ctx.tx
        .select({ n: count() })
        .from(telemetryEvents)
        .where(eq(telemetryEvents.sessionId, ctx.session.sessionId));
      const room = Math.max(MAX_EVENTS_PER_SESSION - n, 0);
      const kept = inWindow.slice(0, room);
      if (kept.length === 0) return { accepted: 0 };

      await ctx.tx.insert(telemetryEvents).values(
        kept.map((e) => ({
          sessionId: ctx.session.sessionId,
          agencyId: ctx.agencyId,
          eventTime: new Date(e.t),
          eventType: e.type,
          keyCategory: e.type === "KEY" ? e.cat : null,
          dwellMs: e.type === "KEY" ? e.dwellMs : null,
          flightMs: e.type === "KEY" ? e.flightMs : null,
          payloadSize: e.type === "PASTE" ? e.size : null,
          area: e.type === "FOCUS" ? null : e.area,
          focusState: e.type === "FOCUS" ? e.state : null,
        })),
      );
      return { accepted: kept.length };
    },
    now,
  );
}

// ---------------------------------------------------------------------------
// Test runs
// ---------------------------------------------------------------------------

/** Saves the files and queues a run of the candidate's own tests. One run at a time. */
export async function requestRun(database: Db, token: string, secret: string | null, input: unknown, now?: Date) {
  const files = parse(workInput, input);
  return withCandidateSession(
    database,
    token,
    secret,
    async (ctx) => {
      await saveFiles(ctx, files);
      const runs = await ctx.tx
        .select({ status: codeRuns.status })
        .from(codeRuns)
        .where(and(eq(codeRuns.sessionId, ctx.session.sessionId), eq(codeRuns.kind, "candidate")));
      if (runs.some((r) => r.status === "queued" || r.status === "running")) {
        throw invalid("A run is already in progress.");
      }
      if (runs.length >= MAX_RUNS_PER_SESSION) throw invalid(`You can run the tests up to ${MAX_RUNS_PER_SESSION} times.`);
      const [run] = await ctx.tx
        .insert(codeRuns)
        .values({
          sessionId: ctx.session.sessionId,
          agencyId: ctx.agencyId,
          kind: "candidate",
          solution: files.solution,
          tests: files.tests,
        })
        .returning({ id: codeRuns.id });
      return { runId: run!.id };
    },
    now,
  );
}

export interface RunView {
  id: string;
  status: string;
  passCount: number | null;
  failCount: number | null;
  durationMs: number | null;
  output: string | null;
}

const runView = {
  id: codeRuns.id,
  status: codeRuns.status,
  passCount: codeRuns.passCount,
  failCount: codeRuns.failCount,
  durationMs: codeRuns.durationMs,
  output: codeRuns.output,
};

/** One of the candidate's own runs. Submission runs (hidden tests) are never returned. */
export async function getRun(database: Db, token: string, secret: string | null, runId: string) {
  parse(z.uuid(), runId);
  return withCandidateSession(database, token, secret, async (ctx): Promise<RunView | null> => {
    const [run] = await ctx.tx
      .select(runView)
      .from(codeRuns)
      .where(and(eq(codeRuns.id, runId), eq(codeRuns.sessionId, ctx.session.sessionId), eq(codeRuns.kind, "candidate")));
    return run ?? null;
  });
}

// ---------------------------------------------------------------------------
// Assistant
// ---------------------------------------------------------------------------

export const promptInput = z.object({
  message: z.string().trim().min(1, "Type a message.").max(MAX_PROMPT_CHARS, `Messages are limited to ${MAX_PROMPT_CHARS} characters.`),
});

/**
 * Stores the candidate's message and the assistant's reply in the
 * conversation (work product), and records ASSISTANT events in telemetry
 * with lengths only.
 */
export async function askAssistant(
  database: Db,
  token: string,
  secret: string | null,
  input: unknown,
  provider: AssistantProvider = assistantProvider(),
  now?: Date,
) {
  const { message } = parse(promptInput, input);
  return withCandidateSession(
    database,
    token,
    secret,
    async (ctx) => {
      if (!ctx.task.assistantEnabled) throw invalid("The assistant is not available in this task.");
      const history = await ctx.tx
        .select({ sender: assistantMessages.sender, content: assistantMessages.content })
        .from(assistantMessages)
        .where(eq(assistantMessages.sessionId, ctx.session.sessionId))
        .orderBy(asc(assistantMessages.createdAt));
      if (history.filter((h) => h.sender === "candidate").length >= MAX_ASSISTANT_PROMPTS) {
        throw invalid(`You can send the assistant up to ${MAX_ASSISTANT_PROMPTS} messages.`);
      }
      const turns = [...history, { sender: "candidate", content: message }] as { sender: "candidate" | "assistant"; content: string }[];
      const reply = await provider.reply(turns, { language: ctx.task.language, instructions: ctx.task.instructions });

      const base = { sessionId: ctx.session.sessionId, agencyId: ctx.agencyId };
      await ctx.tx.insert(assistantMessages).values([
        { ...base, sender: "candidate", content: message, createdAt: ctx.now },
        { ...base, sender: "assistant", content: reply, createdAt: new Date(ctx.now.getTime() + 1) },
      ]);
      await ctx.tx.insert(telemetryEvents).values([
        { ...base, eventTime: ctx.now, eventType: "ASSISTANT", assistantAction: "prompt", payloadSize: message.length, area: "assistant" },
        { ...base, eventTime: ctx.now, eventType: "ASSISTANT", assistantAction: "reply", payloadSize: reply.length, area: "assistant" },
      ]);
      return { reply };
    },
    now,
  );
}

export const insertInput = z.object({ length: z.number().int().min(0).max(MAX_CODE_CHARS) });

/** The candidate inserted an assistant suggestion into their code: records its length only. */
export async function recordAssistantInsert(database: Db, token: string, secret: string | null, input: unknown, now?: Date) {
  const { length } = parse(insertInput, input);
  return withCandidateSession(
    database,
    token,
    secret,
    async (ctx) => {
      if (!ctx.task.assistantEnabled) throw invalid("The assistant is not available in this task.");
      await ctx.tx.insert(telemetryEvents).values({
        sessionId: ctx.session.sessionId,
        agencyId: ctx.agencyId,
        eventTime: ctx.now,
        eventType: "ASSISTANT",
        assistantAction: "insert",
        payloadSize: length,
        area: "editor",
      });
    },
    now,
  );
}

// ---------------------------------------------------------------------------
// Submitting, and the workspace's starting state
// ---------------------------------------------------------------------------

export async function submitSession(database: Db, token: string, secret: string | null, input: unknown, now?: Date) {
  const files = parse(workInput, input);
  return withCandidateSession(
    database,
    token,
    secret,
    async (ctx) => {
      await saveFiles(ctx, files);
      // Work sent just after the deadline (within the grace) counts, but
      // the recorded end is no later than the deadline.
      const endedAt = ctx.now < ctx.session.deadlineAt ? ctx.now : ctx.session.deadlineAt;
      await endSession(ctx.tx, ctx.session.sessionId, ctx.agencyId, "submitted", endedAt);
    },
    now,
  );
}

export interface WorkspaceState {
  sessionId: string;
  startedAt: Date;
  deadlineAt: Date;
  timingSignalsEnabled: boolean;
  task: Omit<TaskContext, "starterCode" | "starterTests">;
  files: { solution: string; tests: string; notes: string };
  messages: { sender: string; content: string }[];
  lastRun: RunView | null;
}

/** Everything the workspace page needs to render. Never includes hidden tests. */
export async function loadWorkspace(database: Db, token: string, secret: string | null, now?: Date) {
  return withCandidateSession(
    database,
    token,
    secret,
    async (ctx): Promise<WorkspaceState> => {
      const id = ctx.session.sessionId;
      const files = await ctx.tx.select().from(workFiles).where(eq(workFiles.sessionId, id));
      const messages = await ctx.tx
        .select({ sender: assistantMessages.sender, content: assistantMessages.content })
        .from(assistantMessages)
        .where(eq(assistantMessages.sessionId, id))
        .orderBy(asc(assistantMessages.createdAt));
      const [lastRun] = await ctx.tx
        .select(runView)
        .from(codeRuns)
        .where(and(eq(codeRuns.sessionId, id), inArray(codeRuns.kind, ["candidate"])))
        .orderBy(desc(codeRuns.createdAt))
        .limit(1);
      const { language, instructions, timeLimitMinutes, assistantEnabled } = ctx.task;
      const task = { language, instructions, timeLimitMinutes, assistantEnabled };
      return {
        sessionId: id,
        startedAt: ctx.session.startedAt,
        deadlineAt: ctx.session.deadlineAt,
        timingSignalsEnabled: ctx.session.timingSignalsEnabled,
        task,
        files: {
          solution: files.find((f) => f.file === "solution")?.content ?? "",
          tests: files.find((f) => f.file === "tests")?.content ?? "",
          notes: files.find((f) => f.file === "notes")?.content ?? "",
        },
        messages,
        lastRun: lastRun ?? null,
      };
    },
    now,
  );
}
