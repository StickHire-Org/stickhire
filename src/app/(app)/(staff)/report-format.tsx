import type { AiScore, WorkScore } from "@/lib/scoring/scores";

/** Shared wording for scores on the candidate and role reports. */

export function workScoreText(work: WorkScore): string {
  if (work.status === "complete") return `${work.total} out of 100`;
  if (work.partialOf === 0) return "Incomplete: nothing marked yet";
  return `Incomplete: ${work.partial} from the criteria marked so far (worth ${work.partialOf} of 100). No total until every criterion is marked.`;
}

export function aiScoreText(ai: AiScore | null): string {
  if (!ai) return "Not worked out yet";
  if (ai.status === "scored") return `${ai.score} out of 100`;
  return `Not applicable: ${ai.reason}`;
}

export function WorkScoreSummary({ work }: { work: WorkScore }) {
  return (
    <p className="score" data-testid="work-score">
      Work score: {workScoreText(work)}
    </p>
  );
}

export const MARK_LABELS = ["0: not shown", "1: weak", "2: partly shown", "3: mostly shown", "4: fully shown"] as const;

/** Dates on reports are shown in London time. */
export { formatDateTime as formatDate } from "@/lib/london";

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
