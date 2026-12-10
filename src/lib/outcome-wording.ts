import type { OutcomeCheckpoint, OutcomeReason, OutcomeResult } from "@/db/schema";

/**
 * The words shown wherever an outcome is asked for or shown: the outcome
 * email, the button page it links to, the outcomes page and the candidate
 * report. Kept in one place so every screen defines the answers the same way.
 */

export const RESULT_LABELS: Record<OutcomeResult, string> = {
  STAYED: "Stayed",
  LEFT: "Left",
  REBATE: "Rebate",
};

/** Shown next to the buttons, so every agency means the same thing by each answer. */
export const RESULT_DEFINITIONS: Record<OutcomeResult, string> = {
  STAYED: "The person is still in the role on this date.",
  LEFT: "The person has left the role, and no rebate or refund was given to the client.",
  REBATE: "The person left within the rebate window and the agency gave the client a rebate or refund.",
};

/** A fixed list, with no free text, so no personal details are written down. */
export const REASON_LABELS: Record<OutcomeReason, string> = {
  skills: "Skills did not match the role",
  fit: "Team or working fit",
  left_for_other_offer: "Left for another offer",
  client_change: "Change at the client (for example a restructure or the role being cut)",
  other: "Other reason",
};

export function checkpointLabel(checkpoint: OutcomeCheckpoint, windowDays: number): string {
  return checkpoint === "DAY30" ? "30 days after the start" : `End of the ${windowDays}-day rebate window`;
}

/** Shown on every report and on the outcomes page. */
export const ONLY_HIRED_NOTE =
  "Only candidates who were hired ever get an outcome. Nothing is known about how the people who were not hired would have done, so outcomes cannot show whether a score was right about them.";
