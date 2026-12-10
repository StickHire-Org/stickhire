import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withAgency, withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { assessmentLinks, ERASURE_PERIOD_DAYS, erasureRequests } from "@/db/schema";
import { recordAudit } from "./audit";
import { BACKUP_RETENTION_DAYS } from "./candidate-notice";
import { keyedHash } from "./derived-keys";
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

/** How long the restore code is kept: a little longer than backups keep data (ADR 011). */
export const RESTORE_CODE_DAYS = BACKUP_RETENTION_DAYS + 5;

/** The keyed code for an agency's candidate reference. Never the reference itself. */
export function restoreCode(agencyId: string, candidateRef: string): string {
  return keyedHash("erasure-restore-code", `${agencyId}:${candidateRef}`).toString("hex");
}

/**
 * Carries out every pending request, and records each in its agency's
 * audit log with the number of records of each type removed. Hourly.
 *
 * Also keeps a short-lived restore code (a keyed hash of the agency and
 * candidate reference) for RESTORE_CODE_DAYS, so the erasure can be
 * re-applied if a backup taken before it is restored. The reference
 * itself is never stored.
 */
export async function processErasureRequests(database: Db, now = new Date()): Promise<ErasureDone[]> {
  return database.transaction(async (tx) => {
    const res = await tx.execute<{
      request_id: string;
      agency_id: string;
      candidate_ref: string;
      result: string;
      counts: Record<string, number>;
      pooled_copy_made: boolean;
    }>(sql`select request_id, agency_id, candidate_ref, result, counts, pooled_copy_made from process_erasure_requests(${now})`);
    const expires = new Date(now.getTime() + RESTORE_CODE_DAYS * 86_400_000);
    for (const r of res.rows) {
      if (r.result === "erased") {
        await tx.execute(
          sql`select record_erasure_restore_code(${r.request_id}, ${restoreCode(r.agency_id, r.candidate_ref)}, ${expires})`,
        );
      }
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

// ---------------------------------------------------------------------------
// After restoring a backup (docs/ops/runbook.md)
// ---------------------------------------------------------------------------

export interface RestoreCodeExport {
  requestId: string;
  agencyId: string;
  requestedAt: string;
  dueBy: string;
  erasedAt: string;
  result: string;
  code: string;
  expiresAt: string;
}

/** Step 1, before a restore: the unexpired restore codes, to keep outside the database being restored. */
export async function exportRestoreCodes(database: Db, now = new Date()): Promise<RestoreCodeExport[]> {
  const res = await database.execute<{
    request_id: string;
    agency_id: string;
    requested_at: Date;
    due_by: string;
    erased_at: Date;
    result: string;
    code: string;
    expires_at: Date;
  }>(sql`select request_id, agency_id, requested_at, due_by::text as due_by, erased_at, result, code, expires_at
          from export_erasure_restore_codes(${now})`);
  return res.rows.map((r) => ({
    requestId: r.request_id,
    agencyId: r.agency_id,
    requestedAt: new Date(r.requested_at).toISOString(),
    dueBy: r.due_by,
    erasedAt: new Date(r.erased_at).toISOString(),
    result: r.result,
    code: r.code,
    expiresAt: new Date(r.expires_at).toISOString(),
  }));
}

/**
 * Step 2, after the restore: finds every candidate reference in the
 * restored data whose code matches an exported one, and erases it again.
 * Also puts back the finished requests and their codes. Safe to run twice.
 * Returns how many candidates were erased again.
 */
export async function reapplyErasures(database: Db, codes: RestoreCodeExport[], now = new Date()): Promise<number> {
  let erased = 0;
  const byAgency = new Map<string, RestoreCodeExport[]>();
  for (const c of codes) {
    if (new Date(c.expiresAt) < now) continue;
    byAgency.set(c.agencyId, [...(byAgency.get(c.agencyId) ?? []), c]);
  }
  for (const [agencyId, list] of byAgency) {
    await withAgency(database, agencyId, async (tx) => {
      const refs = await tx.execute<{ candidate_ref: string }>(
        sql`select candidate_ref from assessment_links union select candidate_ref from assessment_sessions`,
      );
      const byCode = new Map(refs.rows.map((r) => [restoreCode(agencyId, r.candidate_ref), r.candidate_ref]));
      for (const c of list) {
        const ref = byCode.get(c.code);
        if (!ref) {
          await tx.execute(
            sql`select restore_erasure_code(${c.requestId}, ${agencyId}, ${c.requestedAt}, ${c.dueBy}::date, ${c.erasedAt}, ${c.result}, ${c.code}, ${c.expiresAt})`,
          );
          continue;
        }
        const res = await tx.execute<{ counts: Record<string, number>; pooled_copy_made: boolean }>(
          sql`select counts, pooled_copy_made from reapply_erasure(${c.requestId}, ${agencyId}, ${ref}, ${c.requestedAt}, ${c.dueBy}::date, ${c.erasedAt}, ${c.code}, ${c.expiresAt})`,
        );
        await recordAudit(tx, {
          actor: { kind: "system" },
          agencyId,
          action: "erasure.reapplied",
          targetType: "erasure_request",
          targetId: c.requestId,
          metadata: { ...res.rows[0]!.counts },
        });
        erased++;
      }
    });
  }
  return erased;
}
