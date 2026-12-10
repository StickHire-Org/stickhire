import type { FlagRule } from "@/db/schema";
import { RHYTHM_WINDOW, type SessionFeatures } from "./features";

/**
 * Step 2 (ADR 008): integrity flags. A flag asks a person to look at the
 * session. It never changes a score, never decides anything, and its
 * wording never says or implies cheating. Flags are raised only when
 * timing signals were on.
 */

/** Paste ratio above this is worth a look... */
export const PASTE_RATIO_THRESHOLD = 0.4;
/** ...but only once enough was pasted to matter. */
export const PASTE_MIN_CHARS = 200;
/** Key intervals this even across a whole window are worth a look (people vary by much more). */
export const RHYTHM_MIN_STDDEV_MS = 2;

export interface RaisedFlag {
  rule: FlagRule;
  evidence: Record<string, number>;
}

export function raiseFlags(features: SessionFeatures): RaisedFlag[] {
  const t = features.timing;
  if (!t) return [];
  const flags: RaisedFlag[] = [];
  if (t.pasteRatio !== null && t.pasteRatio > PASTE_RATIO_THRESHOLD && t.pastedChars >= PASTE_MIN_CHARS) {
    flags.push({
      rule: "paste_ratio",
      evidence: { pasteRatio: Math.round(t.pasteRatio * 100) / 100, pastedChars: t.pastedChars, typedChars: t.typedChars },
    });
  }
  if (t.minWindowStdDevMs !== null && t.minWindowStdDevMs < RHYTHM_MIN_STDDEV_MS) {
    flags.push({ rule: "typing_rhythm", evidence: { minWindowStdDevMs: t.minWindowStdDevMs, windows: t.rhythmWindows } });
  }
  return flags;
}

// ---------------------------------------------------------------------------
// Wording shown to reviewers. Tested for banned words (tests/unit/scoring).
// ---------------------------------------------------------------------------

export const FLAG_TITLES: Record<FlagRule, string> = {
  paste_ratio: "Worth a look: much of the code was pasted",
  typing_rhythm: "Worth a look: very even typing rhythm",
};

export function flagSummary(rule: FlagRule, evidence: Record<string, number>): string {
  if (rule === "paste_ratio") {
    const pct = Math.round((evidence.pasteRatio ?? 0) * 100);
    return `About ${pct}% of the characters added in the code editor were pasted (${evidence.pastedChars ?? 0} pasted, ${evidence.typedChars ?? 0} typed). The rule looks at anything over ${PASTE_RATIO_THRESHOLD * 100}% once at least ${PASTE_MIN_CHARS} characters are pasted.`;
  }
  return `In at least one stretch of ${RHYTHM_WINDOW} keystrokes, the gaps between keys varied by less than ${RHYTHM_MIN_STDDEV_MS} ms (smallest spread ${evidence.minWindowStdDevMs ?? 0} ms). Typing by hand usually varies much more.`;
}

const INNOCENT_CAUSES_COMMON = ["voice dictation", "assistive technology", "pasting from the candidate's own notes"];
const INNOCENT_CAUSES_EXTRA: Record<FlagRule, string[]> = {
  paste_ratio: ["moving their own code around with cut and paste", "a slow or unreliable keyboard"],
  typing_rhythm: ["a text expander or other input tool", "an on-screen keyboard"],
};

export function innocentCauses(rule: FlagRule): string[] {
  return [...INNOCENT_CAUSES_COMMON, ...INNOCENT_CAUSES_EXTRA[rule]];
}

/** Shown with every flag. */
export const FLAG_GUIDANCE =
  "This does not change any score. It is not a finding about the candidate. If it matters to your decision, talk to the candidate first.";

export const DECISION_LABELS = {
  no_concern: "No concern",
  follow_up: "Follow up with the candidate",
} as const;
