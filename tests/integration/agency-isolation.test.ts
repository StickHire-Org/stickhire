import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withAgency } from "@/db/agency-scope";
import {
  assessmentSessions,
  assistantMessages,
  codeRuns,
  outcomePrompts,
  placementCorrections,
  placementOutcomes,
  placements,
  telemetryEvents,
  workFiles,
} from "@/db/schema";
import { appDb, asAgency, expectDbError, makeAgency, makeAssessment, makeSession, ownerDb } from "../helpers/db";

/**
 * Row-level security: the database itself keeps agencies apart, even when
 * a query has no WHERE clause.
 */
describe("agency isolation (row-level security)", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;
  let sessionA: string;
  let sessionB: string;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
    // Fixtures written by the owner, which is not subject to RLS.
    for (const [agency, set] of [
      [a.agency.id, (id: string) => (sessionA = id)],
      [b.agency.id, (id: string) => (sessionB = id)],
    ] as const) {
      const owner = agency === a.agency.id ? a.admin.id : b.admin.id;
      const { assessmentId } = await makeAssessment(agency, owner);
      const sessionId = await makeSession(agency, assessmentId);
      set(sessionId);
      await ownerDb.insert(telemetryEvents).values({
        eventTime: new Date(),
        sessionId,
        agencyId: agency,
        eventType: "KEY",
        keyCategory: "letter",
        dwellMs: 80,
        flightMs: 120,
        area: "editor",
      });
      await ownerDb.insert(workFiles).values({ sessionId, agencyId: agency, file: "solution", content: "x" });
      await ownerDb.insert(assistantMessages).values({ sessionId, agencyId: agency, sender: "candidate", content: "hi" });
      await ownerDb.insert(codeRuns).values({ sessionId, agencyId: agency, kind: "candidate", solution: "", tests: "" });
      const [placement] = await ownerDb
        .insert(placements)
        .values({ sessionId, agencyId: agency, startDate: "2026-01-05", rebateWindowDays: 90, day30Prompt: false, windowEndDate: "2026-04-05", recordedBy: owner })
        .returning();
      await ownerDb.insert(outcomePrompts).values({
        agencyId: agency,
        placementId: placement!.id,
        checkpoint: "WINDOW_END",
        kind: "first",
        dueDate: "2026-04-05",
        recipientUserId: owner,
        tokenHash: Buffer.from(crypto.randomUUID()),
        sentAt: new Date(),
        expiresAt: new Date(),
      });
      await ownerDb.insert(placementCorrections).values({
        agencyId: agency,
        placementId: placement!.id,
        startDate: "2026-01-06",
        windowEndDate: "2026-04-06",
        correctedBy: owner,
      });
      await ownerDb.insert(placementOutcomes).values({
        sessionId,
        agencyId: agency,
        placementId: placement!.id,
        checkpoint: "WINDOW_END",
        result: "STAYED",
        recordedBy: owner,
        source: "app",
      });
    }
  });

  for (const table of [
    "assessment_sessions",
    "telemetry_events",
    "placement_outcomes",
    "placements",
    "outcome_prompts",
    "placement_corrections",
    "placement_dates",
    "job_roles",
    "task_templates",
    "task_template_versions",
    "assessments",
    "work_files",
    "assistant_messages",
    "code_runs",
  ]) {
    it(`${table}: an agency sees only its own rows, even with no WHERE clause`, async () => {
      const rows = await asAgency<{ agency_id: string }>(a.agency.id, sql.raw(`select agency_id from ${table}`));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.agency_id === a.agency.id)).toBe(true);
    });

    it(`${table}: with no agency context, no rows are visible`, async () => {
      const rows = await asAgency(null, sql.raw(`select * from ${table}`));
      expect(rows).toHaveLength(0);
    });
  }

  it("agencies: an agency sees only itself", async () => {
    const rows = await asAgency<{ id: string }>(a.agency.id, sql`select id from agencies`);
    expect(rows.map((r) => r.id)).toEqual([a.agency.id]);
  });

  it("a query for another agency's session by id returns nothing", async () => {
    const rows = await asAgency(a.agency.id, sql`select * from assessment_sessions where session_id = ${sessionB}`);
    expect(rows).toHaveLength(0);
  });

  it("an agency cannot insert a row for another agency", async () => {
    await expectDbError(
      withAgency(appDb, a.agency.id, (tx) =>
        tx.insert(assessmentSessions).values({
          agencyId: b.agency.id,
          candidateRef: crypto.randomUUID(),
          assessmentId: crypto.randomUUID(),
          noticeVersion: "test",
          noticeAcknowledgedAt: new Date(),
        }),
      ),
      /row-level security/,
    );
  });

  it("an agency cannot update or delete another agency's rows (they are invisible)", async () => {
    const updated = await withAgency(appDb, a.agency.id, (tx) =>
      tx.execute(sql`update assessment_sessions set client_summary = 'x' where session_id = ${sessionB}`),
    );
    expect(updated.rowCount).toBe(0);
    // placement_outcomes is append-only since Phase 5, so delete from a table the app may delete from.
    const deleted = await withAgency(appDb, a.agency.id, (tx) =>
      tx.execute(sql`delete from assessment_sessions where session_id = ${sessionB}`),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it("telemetry cannot point at a session that belongs to another agency", async () => {
    // Even the owner is stopped, by the (session_id, agency_id) foreign key.
    await expectDbError(
      ownerDb.insert(telemetryEvents).values({
        eventTime: new Date(),
        sessionId: sessionB,
        agencyId: a.agency.id,
        eventType: "PASTE",
        payloadSize: 10,
      }),
      /foreign key/,
    );
  });

  it("the agency context does not leak into the next transaction on a pooled connection", async () => {
    await asAgency(a.agency.id, sql`select 1`);
    const rows = await asAgency(null, sql`select current_agency_id() as id`);
    expect(rows).toEqual([{ id: null }]);
  });

  it("sessionA is visible to agency A", async () => {
    const rows = await asAgency(a.agency.id, sql`select * from assessment_sessions where session_id = ${sessionA}`);
    expect(rows).toHaveLength(1);
  });
});
