import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withAgency, withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { assessmentLinks, ERASURE_PERIOD_DAYS, erasureRequests } from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { forbidden, invalid } from "./errors";
import { parse, requireAgency, userActor } from "./guards";
import { addDays, londonToday } from "./london";
import { can } from "./permissions";

/**
 * Erasure (ADR 010). The agency is the controller, so a candidate asks the
 * agency; an agency admin raises the request here with the candidate
 * reference. The hourly job carries it out (well inside the stated
 * ERASURE_PERIOD_DAYS) through process_erasure_requests() (drizzle/0013),
 * which lists every record type it deletes.
 *
 * Once done, the request keeps only its ID, dates and result: the
 * candidate reference is removed, and audit entries that pointed at the
 * erased records point at the request instead. A pooled copy made before
 * the request cannot be found, so it stays (the notice says so). A
 * request that arrives before the copy stops the copy.
 */

export const erasureInput = z.object({
  candidateRef: z.uuid("Enter the candidate reference exactly as shown on their report."),
});

export interface ErasureRequestView {
  id: string;
  requestedAt: Date;
  dueBy: string;
  erasedAt: Date | null;
  result: string | null;
}

export async function requestErasure(database: Db, actor: CurrentUser, input: unknown, now = new Date()) {
  const a = requireAgency(actor, "erasure.request");
  const { candidateRef } = parse(erasureInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const [link] = await tx
      .select({ id: assessmentLinks.id })
      .from(assessmentLinks)
      .where(eq(assessmentLinks.candidateRef, candidateRef))
      .limit(1);
    if (!link) throw invalid("No candidate with this reference was found in your agency.");
    const [pending] = await tx
      .select({ id: erasureRequests.id })
      .from(erasureRequests)
      .where(and(eq(erasureRequests.candidateRef, candidateRef), isNull(erasureRequests.erasedAt)));
    if (pending) throw invalid("An erasure request for this candidate is already waiting to be carried out.");

    const dueBy = addDays(londonToday(now), ERASURE_PERIOD_DAYS);
    const [row] = await tx
      .insert(erasureRequests)
      .values({ agencyId: a.agencyId, candidateRef, requestedAt: now, dueBy })
      .returning({ id: erasureRequests.id });
    // The audit entry names the request, never the candidate reference.
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "erasure.requested",
      targetType: "erasure_request",
      targetId: row!.id,
    });
    return { id: row!.id, dueBy };
  });
}

/** The agency's own requests: IDs, dates and results only. Agency admins. */
export async function listErasureRequests(database: Db, actor: CurrentUser): Promise<ErasureRequestView[]> {
  const a = requireAgency(actor, "erasure.request");
  return withAgency(database, a.agencyId, async (tx) => {
    await recordAudit(tx, { actor: userActor(a), agencyId: a.agencyId, action: "erasure_requests.viewed" });
    return tx
      .select({
        id: erasureRequests.id,
        requestedAt: erasureRequests.requestedAt,
        dueBy: erasureRequests.dueBy,
        erasedAt: erasureRequests.erasedAt,
        result: erasureRequests.result,
      })
      .from(erasureRequests)
      .orderBy(desc(erasureRequests.requestedAt));
  });
}

/** Every agency's requests, as IDs and dates only, with no agency or candidate. StickHire staff. */
export async function erasureOverview(database: Db, actor: CurrentUser): Promise<ErasureRequestView[]> {
  if (!can(actor.role, "erasure.overview")) throw forbidden();
  return withoutAgency(database, async (tx) => {
    const res = await tx.execute<{
      id: string;
      requested_at: Date;
      due_by: string;
      erased_at: Date | null;
      result: string | null;
    }>(sql`select id, requested_at, due_by::text as due_by, erased_at, result from erasure_requests_overview()`);
    await recordAudit(tx, { actor: userActor(actor), agencyId: null, action: "erasure_requests.overview_viewed" });
    return res.rows.map((r) => ({
      id: r.id,
      requestedAt: new Date(r.requested_at),
      dueBy: r.due_by,
      erasedAt: r.erased_at ? new Date(r.erased_at) : null,
      result: r.result,
    }));
  });
}

export interface ErasureDone {
  requestId: string;
  agencyId: string;
  result: string;
  counts: Record<string, number>;
  pooledCopyMade: boolean;
}

/**
 * Carries out every pending request, and records each in its agency's
 * audit log with the number of records of each type removed. Hourly.
 */
export async function processErasureRequests(database: Db, now = new Date()): Promise<ErasureDone[]> {
  return database.transaction(async (tx) => {
    const res = await tx.execute<{
      request_id: string;
      agency_id: string;
      result: string;
      counts: Record<string, number>;
      pooled_copy_made: boolean;
    }>(sql`select request_id, agency_id, result, counts, pooled_copy_made from process_erasure_requests(${now})`);
    for (const r of res.rows) {
      await tx.execute(sql`select set_config('app.agency_id', ${r.agency_id}, true)`);
      await recordAudit(tx, {
        actor: { kind: "system" },
        agencyId: r.agency_id,
        action: "erasure.completed",
        targetType: "erasure_request",
        targetId: r.request_id,
        metadata: { result: r.result, pooledCopyMade: r.pooled_copy_made, ...r.counts },
      });
    }
    return res.rows.map((r) => ({
      requestId: r.request_id,
      agencyId: r.agency_id,
      result: r.result,
      counts: r.counts,
      pooledCopyMade: r.pooled_copy_made,
    }));
  });
}
