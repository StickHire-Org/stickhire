import { sql } from "drizzle-orm";
import { withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { AI_BANDS, type AiBand, WORK_BANDS, type WorkBand } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import type { CurrentUser } from "@/lib/current-user";
import { forbidden } from "@/lib/errors";
import { userActor } from "@/lib/guards";
import { can } from "@/lib/permissions";
import { wilsonInterval } from "./bands";
import { agencyCode } from "./key";
import { currentPoolingSettings, type PoolingSettings } from "./settings";

/**
 * The pooled report: stay rate by score band, across agencies (ADR 010).
 * StickHire staff only, for now; agencies may get it after a data
 * protection review. Bands only, never quarters or dates.
 *
 * Only agencies whose "reports given" meets the threshold are included,
 * since an agency that skips reporting failures would make the pool look
 * better than it is. The database function then applies the rest: no
 * report at all below the pool minimums, and "too few to say" for any
 * band below the band minimum or dominated by one agency.
 */

export type BandRow =
  | { band: string; status: "too_few" }
  | {
      band: string;
      status: "shown";
      placements: number;
      stayed: number;
      stayRate: number;
      interval: [number, number];
      leftForOtherOffer: number;
    };

export type PooledReport =
  | { status: "not_enough"; settings: PoolingSettings }
  | { status: "shown"; settings: PoolingSettings; work: BandRow[]; ai: BandRow[] };

type Row = {
  dimension: "work" | "ai";
  band: string;
  too_few: boolean;
  placements: string | null;
  stayed: string | null;
  left_for_other_offer: string | null;
};

function bandRows(rows: Row[], bands: readonly (WorkBand | AiBand)[]): BandRow[] {
  return bands.map((band): BandRow => {
    const r = rows.find((x) => x.band === band);
    // A band with no records at all is "too few to say" as well.
    if (!r || r.too_few || r.placements === null || r.stayed === null) return { band, status: "too_few" };
    const n = Number(r.placements);
    const stayed = Number(r.stayed);
    return {
      band,
      status: "shown",
      placements: n,
      stayed,
      stayRate: stayed / n,
      interval: wilsonInterval(stayed, n),
      leftForOtherOffer: Number(r.left_for_other_offer ?? 0),
    };
  });
}

export async function getPooledReport(database: Db, actor: CurrentUser, key: Buffer): Promise<PooledReport> {
  if (!can(actor.role, "pooling.report")) throw forbidden();
  return withoutAgency(database, async (tx) => {
    const settings = await currentPoolingSettings(tx);
    const given = await tx.execute<{ agency_id: string; requested: string; given: string }>(
      sql`select agency_id, requested, given from outcome_reports_given()`,
    );
    const codes = given.rows
      .filter((r) => Number(r.requested) > 0 && Number(r.given) * 100 >= settings.minReportsGivenPercent * Number(r.requested))
      .map((r) => agencyCode(r.agency_id, key));
    const result = await tx.execute<Row>(
      sql`select dimension, band, too_few, placements, stayed, left_for_other_offer from pooled_report(${`{${codes.join(",")}}`}::text[])`,
    );
    await recordAudit(tx, { actor: userActor(actor), agencyId: null, action: "pooled_report.viewed" });
    if (result.rows.length === 0) return { status: "not_enough", settings };
    return {
      status: "shown",
      settings,
      work: bandRows(
        result.rows.filter((r) => r.dimension === "work"),
        WORK_BANDS,
      ),
      ai: bandRows(
        result.rows.filter((r) => r.dimension === "ai"),
        AI_BANDS,
      ),
    };
  });
}
