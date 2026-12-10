import { MAX_MARK, type RubricCriterion, type ScoredBy } from "@/db/schema";
import type { AssistantFeatures, HiddenTestsResult } from "./features";

/**
 * Step 3 (ADR 008): scores. Rules only, no learned weights.
 *
 * Work score: each rubric criterion is marked either by the hidden tests
 * (the share that passed) or by a recruiter (0 to 4). The total is the
 * weighted sum, out of 100. Until every criterion has a mark, the work
 * score is "incomplete" and no total is shown.
 *
 * AI-collaboration score: the average of the parts that apply. Integrity
 * flags and focus changes are never inputs to either score.
 */

export interface CriterionScore {
  index: number;
  name: string;
  description: string;
  weight: number;
  scoredBy: ScoredBy;
  /** True when a recruiter needs to mark it (including when the hidden tests could not). */
  needsRecruiter: boolean;
  /** 0 to 1, or null while not yet marked. */
  fraction: number | null;
  /** How the fraction was reached, in words. */
  basis: string;
}

export type WorkScore =
  | { status: "complete"; total: number; criteria: CriterionScore[] }
  | { status: "incomplete"; criteria: CriterionScore[]; partial: number; partialOf: number };

/** The criterion's marker; criteria saved before Phase 4 have none and are marked by a recruiter. */
export const scoredByOf = (c: RubricCriterion): ScoredBy => c.scoredBy ?? "recruiter";

/**
 * @param hidden the hidden-test result, or null while the tests have not finished
 * @param marks the latest recruiter mark per criterion index
 */
export function workScore(rubric: RubricCriterion[], hidden: HiddenTestsResult | null, marks: Map<number, number>): WorkScore {
  const criteria = rubric.map((c, index): CriterionScore => {
    const base = { index, name: c.name, description: c.description, weight: c.weight, scoredBy: scoredByOf(c) };
    const mark = marks.get(index);
    const byRecruiter = (reason: string): CriterionScore => ({
      ...base,
      needsRecruiter: true,
      fraction: mark === undefined ? null : mark / MAX_MARK,
      basis: mark === undefined ? `${reason}Not marked yet.` : `${reason}Marked ${mark} out of ${MAX_MARK} by a recruiter.`,
    });

    if (base.scoredBy === "recruiter") return byRecruiter("");
    if (hidden === null) return { ...base, needsRecruiter: false, fraction: null, basis: "Waiting for the hidden tests to finish." };
    if (hidden.status === "none") return byRecruiter("This task has no hidden tests, so a recruiter marks this. ");
    if (hidden.status === "error" || hidden.status === "timeout" || hidden.passed + hidden.failed === 0) {
      return byRecruiter("The hidden tests could not produce a result, so a recruiter marks this. ");
    }
    const total = hidden.passed + hidden.failed;
    return {
      ...base,
      needsRecruiter: false,
      fraction: hidden.passed / total,
      basis: `${hidden.passed} of ${total} hidden tests passed.`,
    };
  });

  const scored = criteria.filter((c) => c.fraction !== null);
  const sum = (cs: CriterionScore[]) => cs.reduce((s, c) => s + c.weight * (c.fraction ?? 0), 0);
  if (scored.length === criteria.length) return { status: "complete", total: Math.round(sum(criteria)), criteria };
  return {
    status: "incomplete",
    criteria,
    partial: Math.round(sum(scored)),
    partialOf: scored.reduce((s, c) => s + c.weight, 0),
  };
}

// ---------------------------------------------------------------------------
// AI collaboration
// ---------------------------------------------------------------------------

export interface AiComponent {
  name: string;
  /** "scored" counts toward the score; "info" and "not_measured" never do. */
  kind: "scored" | "info" | "not_measured";
  /** 0 to 1 for scored parts that apply; null otherwise. */
  fraction: number | null;
  detail: string;
}

export type AiScore =
  | { status: "scored"; score: number; components: AiComponent[] }
  | { status: "not_applicable"; reason: string; components: AiComponent[] };

export function aiCollaborationScore(a: AssistantFeatures): AiScore {
  const tested: AiComponent = {
    name: "Tested after inserting assistant code",
    kind: "scored",
    fraction: a.inserts > 0 ? a.insertsTestedAfter / a.inserts : null,
    detail:
      a.inserts > 0
        ? `${a.insertsTestedAfter} of ${a.inserts} inserts were followed by a test run.`
        : "No assistant code was inserted.",
  };
  const edited: AiComponent = {
    name: "Reworked inserted code rather than keeping it unchanged",
    kind: "scored",
    fraction: a.insertedBlocks > 0 ? a.insertedBlocksEdited / a.insertedBlocks : null,
    detail:
      a.insertedBlocks > 0
        ? `${a.insertedBlocksEdited} of ${a.insertedBlocks} inserted suggestions were changed before submitting.`
        : "No inserted suggestion was long enough to check.",
  };
  const specificity: AiComponent = {
    name: "Prompts that name something in the code",
    kind: "info",
    fraction: null,
    detail:
      a.prompts > 0
        ? `${a.promptsNamingCode} of ${a.prompts} prompts named a function, class or variable from the code. Information only: not part of the score.`
        : "No prompts. Information only: not part of the score.",
  };
  const flawed: AiComponent = {
    name: "Handling of flawed suggestions",
    kind: "not_measured",
    fraction: null,
    detail: "Not measured in this prototype.",
  };
  const components = [tested, edited, specificity, flawed];

  if (!a.available) return { status: "not_applicable", reason: "The assistant was not available in this task.", components };
  if (a.prompts === 0) return { status: "not_applicable", reason: "The candidate did not use the assistant.", components };
  const applicable = components.filter((c) => c.kind === "scored" && c.fraction !== null);
  if (applicable.length === 0) {
    return { status: "not_applicable", reason: "The candidate used the assistant but did not insert its code.", components };
  }
  const mean = applicable.reduce((s, c) => s + (c.fraction ?? 0), 0) / applicable.length;
  return { status: "scored", score: Math.round(mean * 100), components };
}
