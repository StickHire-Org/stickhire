import { type AiBand, SCORE_BANDS, type WorkBand } from "@/db/schema";
import type { AiScore, WorkScore } from "@/lib/scoring/scores";

/**
 * Score bands for the pooled records. A pooled record holds the band, never
 * the score, so it says less about the person. Four equal bands of 25
 * points, plus a band for a score that does not exist yet or does not apply.
 */

type ScoreBand = (typeof SCORE_BANDS)[number];

export function bandOf(score: number): ScoreBand {
  if (score < 25) return "0-24";
  if (score < 50) return "25-49";
  if (score < 75) return "50-74";
  return "75-100";
}

export function workBand(work: WorkScore | null): WorkBand {
  return work?.status === "complete" ? bandOf(work.total) : "incomplete";
}

export function aiBand(ai: AiScore | null): AiBand {
  return ai?.status === "scored" ? bandOf(ai.score) : "not_applicable";
}

export const BAND_LABELS: Record<WorkBand | AiBand, string> = {
  "0-24": "0 to 24",
  "25-49": "25 to 49",
  "50-74": "50 to 74",
  "75-100": "75 to 100",
  incomplete: "Not fully marked",
  not_applicable: "Not applicable",
};

/**
 * The Wilson score interval for a proportion, at 95%. Better than the
 * simple "plus or minus" interval for small samples and for rates near 0
 * or 1. Returns [low, high] as fractions.
 */
export function wilsonInterval(successes: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  const p = successes / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}
