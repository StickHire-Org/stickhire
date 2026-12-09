import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { telemetryEvents, users } from "@/db/schema";
import { expectDbError, makeAgency, makeAssessment, makeSession, ownerDb } from "../helpers/db";

describe("schema rules", () => {
  let agencyId: string;
  let sessionId: string;

  beforeAll(async () => {
    const a = await makeAgency();
    agencyId = a.agency.id;
    const { assessmentId } = await makeAssessment(agencyId, a.admin.id);
    sessionId = await makeSession(agencyId, assessmentId);
  });

  const event = (overrides: Partial<typeof telemetryEvents.$inferInsert>) =>
    ownerDb.insert(telemetryEvents).values({ eventTime: new Date(), sessionId, agencyId, eventType: "KEY", ...overrides });

  it("accepts all six telemetry event types", async () => {
    for (const eventType of ["KEY", "PASTE", "FOCUS", "RUN", "TEST_RESULT", "ASSISTANT"]) {
      await expect(event({ eventType })).resolves.toBeDefined();
    }
  });

  it("rejects an unknown event type", async () => {
    await expectDbError(event({ eventType: "EDIT" }), /telemetry_events_type_valid/);
  });

  it("rejects an unknown key category and negative timings", async () => {
    await expectDbError(event({ keyCategory: "a" }), /key_category_valid/);
    await expectDbError(event({ dwellMs: -1 }), /non_negative/);
  });

  it("has no column that could hold key values or content", async () => {
    const res = await ownerDb.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'telemetry_events' order by ordinal_position`,
    );
    expect(res.rows.map((r) => r.column_name)).toEqual([
      "event_time",
      "session_id",
      "agency_id",
      "event_type",
      "key_category",
      "dwell_ms",
      "flight_ms",
      "payload_size",
      "area",
      "focus_state",
      "run_status",
      "duration_ms",
      "pass_count",
      "fail_count",
      "assistant_action",
    ]);
  });

  it("requires agency users to have an agency and StickHire staff to have none", async () => {
    await expectDbError(
      ownerDb.insert(users).values({ email: "x1@agency.example", role: "recruiter" }),
      /users_agency_matches_role/,
    );
    await expectDbError(
      ownerDb.insert(users).values({ email: "x2@agency.example", role: "stickhire_staff", agencyId }),
      /users_agency_matches_role/,
    );
  });

  it("stores emails in lower case only", async () => {
    await expectDbError(
      ownerDb.insert(users).values({ email: "Mixed@agency.example", role: "recruiter", agencyId }),
      /users_email_lowercase/,
    );
  });
});
