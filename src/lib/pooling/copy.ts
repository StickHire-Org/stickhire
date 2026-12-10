import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { calibrationRecords, type OutcomeReason, type OutcomeResult } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { londonToday } from "@/lib/london";
import { scoresForSessions } from "@/lib/reports";
import { RULES_VERSION } from "@/lib/scoring/features";
import { aiBand, workBand } from "./bands";
import { agencyCode } from "./key";

/**
 * Copies placements whose final outcome was first recorded at least
 * copy_after_days ago into the pool, as pseudonymous records (ADR 010).
 * Daily, only while pooling is on.
 *
 * Everything happens in one transaction, across agencies:
 * 1. claim_calibration_copies() picks and locks the due placements,
 *    leaving out any with an erasure request pending.
 * 2. For each agency, its scores are read under its own row-level
 *    security context and reduced to bands.
 * 3. The records are shuffled and inserted together, with random IDs and
 *    no timestamps, so their order says nothing about which placement or
 *    agency each came from.
 * 4. mark_placements_copied() checks again for erasure requests and marks
 *    the placements; if a request got in first, nothing is copied and the
 *    next run tries again without that placement.
 *
 * The audit log gets one system entry with the count only.
 */

type Due = {
  placement_id: string;
  agency_id: string;
  session_id: string;
  result: OutcomeResult;
  reason_category: OutcomeReason | null;
};

/** A Postgres array literal of values the database produced (UUIDs). */
const pgArray = (values: string[]) => `{${values.join(",")}}`;

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

/** True when a run was refused because an erasure request arrived for one of its placements. */
export function isErasureRace(err: unknown): boolean {
  const text = (e: unknown): string => (e instanceof Error ? `${e.message} ${text(e.cause)}` : "");
  return text(err).includes("erasure_pending");
}

export async function copyDuePlacements(database: Db, key: Buffer, today = londonToday()): Promise<number> {
  return database.transaction(async (tx) => {
    const due = await tx.execute<Due>(
      sql`select placement_id, agency_id, session_id, result, reason_category from claim_calibration_copies(${today}::date)`,
    );
    if (due.rows.length === 0) return 0;

    const byAgency = new Map<string, Due[]>();
    for (const row of due.rows) byAgency.set(row.agency_id, [...(byAgency.get(row.agency_id) ?? []), row]);

    const records: (typeof calibrationRecords.$inferInsert)[] = [];
    for (const [agencyId, rows] of byAgency) {
      await tx.execute(sql`select set_config('app.agency_id', ${agencyId}, true)`);
      const scores = await scoresForSessions(
        tx,
        rows.map((r) => r.session_id),
      );
      const code = agencyCode(agencyId, key);
      for (const r of rows) {
        const s = scores.get(r.session_id);
        records.push({
          agencyCode: code,
          rulesVersion: s?.rulesVersion ?? RULES_VERSION,
          workBand: workBand(s?.work ?? null),
          aiBand: aiBand(s?.ai ?? null),
          outcome: r.result,
          reasonCategory: r.reason_category,
        });
      }
    }
    await tx.execute(sql`select set_config('app.agency_id', '', true)`);

    await tx.insert(calibrationRecords).values(shuffle(records));
    await tx.execute(sql`select mark_placements_copied(${pgArray(due.rows.map((r) => r.placement_id))}::uuid[])`);
    await recordAudit(tx, {
      actor: { kind: "system" },
      agencyId: null,
      action: "pooling.copied",
      metadata: { copied: records.length },
    });
    return records.length;
  });
}
