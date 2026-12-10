import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { calibrationRecords, placements, poolingSettings } from "@/db/schema";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { submitSession } from "@/lib/candidate-session";
import { requestErasure } from "@/lib/erasure";
import { recordOutcome, recordPlacement } from "@/lib/outcomes";
import { aiBand, bandOf, wilsonInterval, workBand } from "@/lib/pooling/bands";
import { copyDuePlacements, isErasureRace } from "@/lib/pooling/copy";
import { agencyCode, poolingKey } from "@/lib/pooling/key";
import { getPooledReport } from "@/lib/pooling/report";
import { changePoolingSettings, poolingSettingsHistory } from "@/lib/pooling/settings";
import { getCandidateReport } from "@/lib/reports";
import { appDb, asAgency, expectDbError, makeAgency, makeAssessment, makeUser, ownerDb } from "../helpers/db";

/**
 * Pooled calibration records (ADR 010). Synthetic data only. The key is
 * generated here for the test run and never written anywhere.
 */

const START = { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true };
const noon = (date: string) => new Date(`${date}T11:00:00Z`);
const KEY = randomBytes(32);
const KEY_B64 = KEY.toString("base64");
const randomCode = () => randomBytes(32).toString("hex");

type Rec = { band?: string; ai?: string; outcome?: "STAYED" | "LEFT"; code: string };

/** Inserts pooled records as the app role (it may add, never read). */
async function addRecords(recs: Rec[]) {
  await appDb.insert(calibrationRecords).values(
    recs.map((r) => ({
      agencyCode: r.code,
      rulesVersion: "rules-1",
      workBand: r.band ?? "50-74",
      aiBand: r.ai ?? "not_applicable",
      outcome: r.outcome ?? "STAYED",
      reasonCategory: r.outcome === "LEFT" ? ("left_for_other_offer" as const) : null,
    })),
  );
}

type ReportRow = { dimension: string; band: string; too_few: boolean; placements: string | null; stayed: string | null };
const report = async (codes: string[]) =>
  asAgency<ReportRow>(null, sql`select * from pooled_report(${`{${codes.join(",")}}`}::text[])`);

describe("pooled records: access", () => {
  it("lets the app role add pooled records but never read, change or delete them", async () => {
    const code = randomCode();
    await addRecords([{ code }]);
    for (const agencyId of [null, (await makeAgency()).agency.id]) {
      await expectDbError(asAgency(agencyId, sql`select * from calibration_records`), /permission denied/);
      await expectDbError(asAgency(agencyId, sql`select count(*) from calibration_records`), /permission denied/);
      await expectDbError(asAgency(agencyId, sql`update calibration_records set outcome = 'LEFT'`), /permission denied/);
      await expectDbError(asAgency(agencyId, sql`delete from calibration_records`), /permission denied/);
    }
    await expectDbError(asAgency(null, sql`select * from placement_final_outcomes`), /permission denied/);
    const [row] = await ownerDb.select().from(calibrationRecords).where(eq(calibrationRecords.agencyCode, code));
    expect(row?.outcome).toBe("STAYED");
  });

  it("holds no session, candidate, agency, template or date field", async () => {
    const cols = await ownerDb.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'calibration_records' order by column_name`,
    );
    expect(cols.rows.map((c) => c.column_name)).toEqual([
      "agency_code",
      "ai_band",
      "id",
      "outcome",
      "reason_category",
      "rules_version",
      "work_band",
    ]);
  });

  it("lets only StickHire staff see the pooled report or change the settings", async () => {
    const { admin, recruiter } = await makeAgency();
    for (const user of [admin, recruiter]) {
      await expect(getPooledReport(appDb, user, KEY)).rejects.toThrow(/permission/);
      await expect(poolingSettingsHistory(appDb, user)).rejects.toThrow(/permission/);
    }
  });
});

describe("pooled report thresholds", () => {
  // 5 agencies x 6 records = 30, all in band 50-74. Each agency is 20% of the band.
  const codes = Array.from({ length: 5 }, randomCode);
  const pool: Rec[] = codes.flatMap((code) =>
    Array.from({ length: 6 }, (_, i) => ({ code, outcome: i < 4 ? ("STAYED" as const) : ("LEFT" as const) })),
  );

  beforeAll(async () => {
    await addRecords(pool);
  });

  it("returns nothing at all when the pool has too few agencies", async () => {
    expect(await report(codes.slice(0, 4))).toEqual([]);
  });

  it("returns nothing at all when the pool has too few placements", async () => {
    const small = codes.map(randomCode);
    await addRecords(small.flatMap((code) => Array.from({ length: 5 }, () => ({ code })))); // 25 < 30
    expect(await report(small)).toEqual([]);
  });

  it("shows counts for a band that meets every threshold", async () => {
    const rows = await report(codes);
    const band = rows.find((r) => r.dimension === "work" && r.band === "50-74")!;
    expect(band).toMatchObject({ too_few: false, placements: "30", stayed: "20" });
  });

  it("says 'too few' (with no numbers) for a band below the minimum, and never a rate", async () => {
    const extra = codes.map(randomCode);
    await addRecords([
      ...extra.flatMap((code) => Array.from({ length: 6 }, () => ({ code }))),
      // Four in band 0-24, from four agencies: below the minimum of 5.
      ...extra.slice(0, 4).map((code) => ({ code, band: "0-24" })),
    ]);
    const low = (await report(extra)).find((r) => r.dimension === "work" && r.band === "0-24")!;
    expect(low).toMatchObject({ too_few: true, placements: null, stayed: null });
  });

  it("says 'too few' for a band where one agency holds more than 40%", async () => {
    const skew = codes.map(randomCode);
    await addRecords([
      ...skew.flatMap((code) => Array.from({ length: 6 }, () => ({ code }))),
      // Band 75-100: 5 from the first agency, 1 each from two others: 5/7 = 71%.
      ...Array.from({ length: 5 }, () => ({ code: skew[0]!, band: "75-100" })),
      { code: skew[1]!, band: "75-100" },
      { code: skew[2]!, band: "75-100" },
    ]);
    const rows = await report(skew);
    expect(rows.find((r) => r.dimension === "work" && r.band === "75-100")).toMatchObject({ too_few: true, placements: null });
    // The 50-74 band, where each agency holds 20%, is still shown.
    expect(rows.find((r) => r.dimension === "work" && r.band === "50-74")).toMatchObject({ too_few: false });
  });

  it("applies a stricter setting at once, records who changed it and why, and refuses anything looser", async () => {
    const staff = await makeUser(null, "stickhire_staff");
    const values = { minPlacements: 30, minPerBand: 5, minReportsGivenPercent: 70, maxAgencySharePercent: 40, copyAfterDays: 30 };
    await changePoolingSettings(appDb, staff, { ...values, minAgencies: 6, reason: "Test: stricter" });
    expect(await report(codes)).toEqual([]);

    const [latest] = (await poolingSettingsHistory(appDb, staff)).slice(0, 1);
    expect(latest).toMatchObject({ settings: { minAgencies: 6, reason: "Test: stricter" }, changedBy: staff.email });
    const audit = await ownerDb.execute(sql`select 1 from audit_log where action = 'pooling_settings.changed' and actor_user_id = ${staff.id}`);
    expect(audit.rows).toHaveLength(1);

    await expect(changePoolingSettings(appDb, staff, { ...values, minAgencies: 4, reason: "looser" })).rejects.toThrow(/at least 5/);
    await expect(changePoolingSettings(appDb, staff, { ...values, minAgencies: 5, maxAgencySharePercent: 41, reason: "x" })).rejects.toThrow(/at most 40/);
    await expectDbError(
      ownerDb.insert(poolingSettings).values({ ...values, minAgencies: 4, reason: "bypass" }),
      /pooling_settings_min_agencies_floor/,
    );
    await expectDbError(asAgency(null, sql`update pooling_settings set min_agencies = 5`), /permission denied/);

    await changePoolingSettings(appDb, staff, { ...values, minAgencies: 5, reason: "Test: back to approved values" });
    expect(await report(codes)).not.toEqual([]);
  });
});

describe("bands and intervals", () => {
  it("reduces scores to four bands, with a band for scores that are missing or do not apply", () => {
    expect([0, 24, 25, 49, 50, 74, 75, 100].map(bandOf)).toEqual(["0-24", "0-24", "25-49", "25-49", "50-74", "50-74", "75-100", "75-100"]);
    expect(workBand(null)).toBe("incomplete");
    expect(workBand({ status: "incomplete", criteria: [], partial: 10, partialOf: 60 })).toBe("incomplete");
    expect(aiBand({ status: "not_applicable", reason: "x", components: [] })).toBe("not_applicable");
  });

  it("gives a Wilson interval that stays within 0 and 1", () => {
    const [lo, hi] = wilsonInterval(20, 30);
    expect(lo).toBeCloseTo(0.488, 2);
    expect(hi).toBeCloseTo(0.808, 2);
    expect(wilsonInterval(0, 5)[0]).toBe(0);
    expect(wilsonInterval(5, 5)[1]).toBeCloseTo(1, 5);
  });
});

describe("copying placements into the pool", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  const logs: string[] = [];

  beforeAll(async () => {
    a = await makeAgency();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function settledPlacement(result: "STAYED" | "LEFT" = "STAYED") {
    const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id);
    const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, START);
    if (started.status !== "started") throw new Error("expected started");
    await submitSession(appDb, token, started.resumeSecret, { solution: "", tests: "" });
    const p = await recordPlacement(appDb, a.recruiter, started.sessionId, { startDate: "2027-01-04" }, noon("2027-01-04"));
    // Window ends 2027-04-04 (90 days). Recorded on 2027-04-05.
    await recordOutcome(
      appDb,
      a.recruiter,
      p.id,
      result === "STAYED" ? { checkpoint: "WINDOW_END", result } : { checkpoint: "WINDOW_END", result, reason: "fit" },
      noon("2027-04-05"),
    );
    const { candidateRef } = await getCandidateReport(appDb, a.recruiter, started.sessionId);
    return { placementId: p.id, sessionId: started.sessionId, candidateRef };
  }
  const copiedFlag = async (id: string) => (await ownerDb.select().from(placements).where(eq(placements.id, id)))[0]?.copied;
  const recordsFor = (code: string) => ownerDb.select().from(calibrationRecords).where(eq(calibrationRecords.agencyCode, code));

  it("copies a placement 30 days after its final outcome is first recorded, as bands with a keyed agency code", async () => {
    const stayed = await settledPlacement("STAYED");
    const left = await settledPlacement("LEFT");
    const code = agencyCode(a.agency.id, KEY);

    await copyDuePlacements(appDb, KEY, "2027-05-04"); // 29 days later
    expect(await copiedFlag(stayed.placementId)).toBe(false);

    await copyDuePlacements(appDb, KEY, "2027-05-05"); // 30 days later
    expect(await copiedFlag(stayed.placementId)).toBe(true);
    expect(await copiedFlag(left.placementId)).toBe(true);
    const recs = await recordsFor(code);
    expect(recs.map((r) => r.outcome).sort()).toEqual(["LEFT", "STAYED"]);
    expect(recs.find((r) => r.outcome === "LEFT")).toMatchObject({ reasonCategory: "fit", workBand: "incomplete" });
    // The code is the keyed hash, not the agency ID.
    expect(code).not.toContain(a.agency.id.replaceAll("-", ""));
    expect(recs.every((r) => r.agencyCode === code && !JSON.stringify(r).includes(a.agency.id))).toBe(true);

    // Never copied twice.
    await copyDuePlacements(appDb, KEY, "2027-06-01");
    expect(await recordsFor(code)).toHaveLength(2);
  });

  it("does not copy a placement once an erasure request exists for the candidate", async () => {
    const p = await settledPlacement();
    await requestErasure(appDb, a.admin, { candidateRef: p.candidateRef });
    const before = (await recordsFor(agencyCode(a.agency.id, KEY))).length;
    await copyDuePlacements(appDb, KEY, "2027-06-01");
    expect(await copiedFlag(p.placementId)).toBe(false);
    expect(await recordsFor(agencyCode(a.agency.id, KEY))).toHaveLength(before);

    // And a batch is refused outright if a request arrives between claiming and marking.
    const err = await appDb
      .transaction((tx) => tx.execute(sql`select mark_placements_copied(${`{${p.placementId}}`}::uuid[])`))
      .catch((e: unknown) => e);
    expect(isErasureRace(err)).toBe(true);
    expect(await copiedFlag(p.placementId)).toBe(false);
  });

  it("never puts the key in the database, the audit log or the logs", async () => {
    for (const fn of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, fn).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
    }
    await settledPlacement();
    expect(await copyDuePlacements(appDb, KEY, "2027-07-01")).toBeGreaterThan(0);
    await getPooledReport(appDb, await makeUser(null, "stickhire_staff"), KEY);
    const forms = [KEY_B64, KEY.toString("hex"), KEY.toString("base64url")];
    const tables = await ownerDb.execute<{ schema: string; name: string }>(
      sql`select table_schema as schema, table_name as name from information_schema.tables
           where table_schema in ('public', 'pgboss', 'drizzle') and table_type = 'BASE TABLE'`,
    );
    expect(tables.rows.length).toBeGreaterThan(20);
    for (const t of tables.rows) {
      for (const form of forms) {
        const hit = await ownerDb.execute(
          sql`select 1 from ${sql.identifier(t.schema)}.${sql.identifier(t.name)} x where x::text like ${`%${form}%`} limit 1`,
        );
        expect(hit.rows, `${t.schema}.${t.name}`).toHaveLength(0);
      }
    }
    for (const line of logs) for (const form of forms) expect(line).not.toContain(form);

    // A bad key is reported without its value.
    const short = randomBytes(8).toString("base64");
    expect(() => poolingKey({ POOLING_KEY: short })).toThrow(/at least 32 bytes/);
    try {
      poolingKey({ POOLING_KEY: short });
    } catch (e) {
      expect(String(e)).not.toContain(short);
    }
    expect(() => poolingKey({})).toThrow(/POOLING_KEY is not set/);
  });
});
