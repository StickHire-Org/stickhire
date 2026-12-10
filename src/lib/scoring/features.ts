import { splitReply } from "@/lib/assistant/split-reply";

/**
 * Step 1 of scoring (ADR 008): measure what happened in a session.
 *
 * Pure functions over the session's telemetry, assistant conversation,
 * final solution and hidden-test result. No database, no clock, so every
 * number on a report can be reproduced from the same inputs.
 *
 * Timing measures (paste ratio, typing rhythm, focus) are worked out only
 * when timing signals were on. Nothing here identifies a person: typing
 * rhythm is compared with fixed thresholds, never with another session.
 */

/** Bump when any rule in src/lib/scoring changes, so old results stay explained by old rules. */
export const RULES_VERSION = "rules-1";

/** Assistant code blocks shorter than this are ignored when checking for edits (too short to tell). */
export const MIN_BLOCK_CHARS = 20;
/** Typing rhythm is measured over windows of this many consecutive key intervals. */
export const RHYTHM_WINDOW = 100;

export interface TelemetryRow {
  eventTime: Date;
  eventType: string;
  keyCategory: string | null;
  flightMs: number | null;
  payloadSize: number | null;
  area: string | null;
  focusState: string | null;
  assistantAction: string | null;
}

export type HiddenTestsResult =
  | { status: "none" }
  | { status: "passed" | "failed" | "error" | "timeout"; passed: number; failed: number };

export interface FeatureInput {
  timingSignalsEnabled: boolean;
  assistantEnabled: boolean;
  endedAt: Date;
  events: TelemetryRow[];
  assistantMessages: { sender: string; content: string }[];
  starterCode: string;
  finalSolution: string;
  hiddenTests: HiddenTestsResult;
}

export interface TimingFeatures {
  /** Characters typed into the code editor (letters, digits, symbols, Enter). */
  typedChars: number;
  /** Characters pasted into the code editor. */
  pastedChars: number;
  /** pasted / (pasted + typed), or null when nothing was added. */
  pasteRatio: number | null;
  /** How many 100-interval windows were measured. */
  rhythmWindows: number;
  /** The smallest spread (standard deviation) of key intervals in any window, or null with no full window. */
  minWindowStdDevMs: number | null;
  /** Times the page was hidden (another tab or app). Information only. */
  focusLeftCount: number;
  focusAwayMs: number;
}

export interface AssistantFeatures {
  available: boolean;
  prompts: number;
  inserts: number;
  /** Inserts followed by a test run before the session ended. */
  insertsTestedAfter: number;
  /** Inserted suggestions long enough to check (at least MIN_BLOCK_CHARS). */
  insertedBlocks: number;
  /** Of those, how many do not appear unchanged in the final solution. */
  insertedBlocksEdited: number;
  /** Prompts that name something defined in the code. Information only. */
  promptsNamingCode: number;
}

export interface SessionFeatures {
  hiddenTests: HiddenTestsResult;
  timing: TimingFeatures | null;
  assistant: AssistantFeatures;
}

const TYPED = new Set(["letter", "digit", "symbol", "enter"]);

export function computeFeatures(input: FeatureInput): SessionFeatures {
  const events = [...input.events].sort((a, b) => a.eventTime.getTime() - b.eventTime.getTime());
  return {
    hiddenTests: input.hiddenTests,
    timing: input.timingSignalsEnabled ? timingFeatures(events, input.endedAt) : null,
    assistant: assistantFeatures(input, events),
  };
}

function timingFeatures(events: TelemetryRow[], endedAt: Date): TimingFeatures {
  const editorKeys = events.filter((e) => e.eventType === "KEY" && e.area === "editor");
  const typedChars = editorKeys.filter((e) => e.keyCategory && TYPED.has(e.keyCategory)).length;
  const pastedChars = events
    .filter((e) => e.eventType === "PASTE" && e.area === "editor")
    .reduce((sum, e) => sum + (e.payloadSize ?? 0), 0);
  const added = typedChars + pastedChars;
  const flights = editorKeys.map((e) => e.flightMs).filter((f): f is number => f !== null);
  const rhythm = minWindowStdDev(flights, RHYTHM_WINDOW);

  let focusLeftCount = 0;
  let focusAwayMs = 0;
  let hiddenAt: number | null = null;
  for (const e of events) {
    if (e.eventType !== "FOCUS") continue;
    if (e.focusState === "hidden" && hiddenAt === null) {
      focusLeftCount++;
      hiddenAt = e.eventTime.getTime();
    } else if (e.focusState === "visible" && hiddenAt !== null) {
      focusAwayMs += e.eventTime.getTime() - hiddenAt;
      hiddenAt = null;
    }
  }
  if (hiddenAt !== null) focusAwayMs += Math.max(0, endedAt.getTime() - hiddenAt);

  return {
    typedChars,
    pastedChars,
    pasteRatio: added === 0 ? null : pastedChars / added,
    rhythmWindows: rhythm.windows,
    minWindowStdDevMs: rhythm.min,
    focusLeftCount,
    focusAwayMs,
  };
}

/** The smallest standard deviation over every run of `size` consecutive values. */
export function minWindowStdDev(values: number[], size: number): { windows: number; min: number | null } {
  if (values.length < size) return { windows: 0, min: null };
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < size; i++) {
    sum += values[i]!;
    sumSq += values[i]! ** 2;
  }
  const sd = () => Math.sqrt(Math.max(0, sumSq / size - (sum / size) ** 2));
  let min = sd();
  for (let i = size; i < values.length; i++) {
    sum += values[i]! - values[i - size]!;
    sumSq += values[i]! ** 2 - values[i - size]! ** 2;
    min = Math.min(min, sd());
  }
  return { windows: values.length - size + 1, min: Math.round(min * 100) / 100 };
}

function assistantFeatures(input: FeatureInput, events: TelemetryRow[]): AssistantFeatures {
  const prompts = input.assistantMessages.filter((m) => m.sender === "candidate");
  const inserts = events.filter((e) => e.eventType === "ASSISTANT" && e.assistantAction === "insert");
  const runs = events.filter((e) => e.eventType === "RUN");
  const insertsTestedAfter = inserts.filter((i) => runs.some((r) => r.eventTime > i.eventTime)).length;

  // Which suggestions were inserted: only the length of an insert is
  // recorded, so a code block counts as inserted when an insert of exactly
  // its length happened. Each insert matches one block at most.
  const blocks = input.assistantMessages
    .filter((m) => m.sender === "assistant")
    .flatMap((m) => splitReply(m.content).filter((p) => p.kind === "code").map((p) => p.content));
  const unmatched = inserts.map((i) => i.payloadSize ?? -1);
  const inserted: string[] = [];
  for (const block of blocks) {
    const at = unmatched.indexOf(block.length);
    if (at === -1) continue;
    unmatched.splice(at, 1);
    if (block.trim().length >= MIN_BLOCK_CHARS) inserted.push(block.trim());
  }
  const insertedBlocksEdited = inserted.filter((b) => !input.finalSolution.includes(b)).length;

  const names = definedNames(`${input.starterCode}\n${input.finalSolution}`);
  const promptsNamingCode = prompts.filter((p) => names.some((n) => new RegExp(`\\b${n}\\b`).test(p.content))).length;

  return {
    available: input.assistantEnabled,
    prompts: prompts.length,
    inserts: inserts.length,
    insertsTestedAfter,
    insertedBlocks: inserted.length,
    insertedBlocksEdited,
    promptsNamingCode,
  };
}

/** Names defined in Python or JavaScript code: functions, classes and assigned variables (3+ characters). */
export function definedNames(code: string): string[] {
  const names = new Set<string>();
  const patterns = [/\b(?:def|class|function)\s+([A-Za-z_]\w{2,})/g, /\b(?:const|let|var)\s+([A-Za-z_]\w{2,})/g, /^\s*([A-Za-z_]\w{2,})\s*=[^=]/gm];
  for (const re of patterns) for (const m of code.matchAll(re)) names.add(m[1]!);
  return [...names];
}
