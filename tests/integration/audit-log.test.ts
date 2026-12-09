import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { withAgency, withoutAgency } from "@/db/agency-scope";
import { recordAudit } from "@/lib/audit";
import { appDb, asAgency, makeAgency, ownerDb, expectDbError } from "../helpers/db";

describe("audit log", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
    await withAgency(appDb, a.agency.id, (tx) =>
      recordAudit(tx, {
        actor: { kind: "user", userId: a.admin.id, role: "agency_admin" },
        agencyId: a.agency.id,
        action: "team.viewed",
      }),
    );
  });

  it("the app role cannot update entries", async () => {
    await expectDbError(
      withAgency(appDb, a.agency.id, (tx) => tx.execute(sql`update audit_log set action = 'x'`)),
      /permission denied/,
    );
  });

  it("the app role cannot delete entries", async () => {
    await expectDbError(
      withAgency(appDb, a.agency.id, (tx) => tx.execute(sql`delete from audit_log`)),
      /permission denied/,
    );
  });

  it("even the owner role cannot update or delete entries", async () => {
    await expectDbError(ownerDb.execute(sql`update audit_log set action = 'x'`), /append-only/);
    await expectDbError(ownerDb.execute(sql`delete from audit_log`), /append-only/);
  });

  it("an agency reads only its own entries", async () => {
    const rows = await asAgency<{ agency_id: string }>(b.agency.id, sql`select agency_id from audit_log`);
    expect(rows.every((r) => r.agency_id === b.agency.id)).toBe(true);
    expect(rows.some((r) => r.agency_id === a.agency.id)).toBe(false);
  });

  it("an entry cannot be written into another agency's log", async () => {
    await expectDbError(
      withAgency(appDb, a.agency.id, (tx) =>
        recordAudit(tx, { actor: { kind: "system" }, agencyId: b.agency.id, action: "team.viewed" }),
      ),
      /row-level security/,
    );
  });

  it("entries without an agency can be written only outside any agency context", async () => {
    await expect(
      withoutAgency(appDb, (tx) => recordAudit(tx, { actor: { kind: "system" }, agencyId: null, action: "auth.signed_in" })),
    ).resolves.toBeUndefined();
    await expectDbError(
      withAgency(appDb, a.agency.id, (tx) =>
        recordAudit(tx, { actor: { kind: "system" }, agencyId: null, action: "auth.signed_in" }),
      ),
      /row-level security/,
    );
  });
});
