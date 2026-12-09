import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { authSessions, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { changeRole, findActiveUserByEmail, inviteUser, listTeam, setActive } from "@/lib/team";
import { appDb, asAgency, makeAgency, ownerDb } from "../helpers/db";

describe("team management", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
  });

  it("lists only the admin's own agency", async () => {
    const team = await listTeam(appDb, a.admin);
    const emails = team.map((m) => m.email);
    expect(emails).toContain(a.admin.email);
    expect(emails).toContain(a.recruiter.email);
    expect(emails).not.toContain(b.admin.email);
  });

  it("does not let recruiters or StickHire staff list the team", async () => {
    await expect(listTeam(appDb, a.recruiter)).rejects.toMatchObject({ kind: "forbidden" });
    const staff = { id: crypto.randomUUID(), email: "s@stickhire.example", name: null, role: "stickhire_staff", agencyId: null } as const;
    await expect(listTeam(appDb, staff)).rejects.toMatchObject({ kind: "forbidden" });
  });

  it("invites a user into the admin's agency, lower-casing the email, and records it", async () => {
    const { id } = await inviteUser(appDb, a.admin, { email: "  New.Person@Agency.example ", role: "recruiter" });
    const [row] = await ownerDb.select().from(users).where(eq(users.id, id));
    expect(row).toMatchObject({ email: "new.person@agency.example", agencyId: a.agency.id, role: "recruiter" });
    const audit = await asAgency(a.agency.id, sql`select * from audit_log where action = 'team.user_invited' and target_id = ${id}`);
    expect(audit).toHaveLength(1);
  });

  it("rejects invalid input", async () => {
    await expect(inviteUser(appDb, a.admin, { email: "not-an-email", role: "recruiter" })).rejects.toBeInstanceOf(AppError);
    await expect(inviteUser(appDb, a.admin, { email: "x@agency.example", role: "stickhire_staff" })).rejects.toMatchObject({
      kind: "invalid",
    });
    await expect(inviteUser(appDb, a.admin, { email: "x@agency.example" })).rejects.toMatchObject({ kind: "invalid" });
  });

  it("gives the same message for an address already used in another agency", async () => {
    await expect(inviteUser(appDb, a.admin, { email: b.admin.email, role: "recruiter" })).rejects.toThrow(
      "This email address cannot be invited.",
    );
  });

  it("cannot change the role of another agency's user", async () => {
    await expect(changeRole(appDb, a.admin, { userId: b.recruiter.id, role: "agency_admin" })).rejects.toMatchObject({
      kind: "not_found",
    });
    const [row] = await ownerDb.select().from(users).where(eq(users.id, b.recruiter.id));
    expect(row?.role).toBe("recruiter");
  });

  it("cannot deactivate another agency's user", async () => {
    await expect(setActive(appDb, a.admin, { userId: b.recruiter.id }, false)).rejects.toMatchObject({ kind: "not_found" });
  });

  it("does not let an admin change their own role or deactivate themselves", async () => {
    await expect(changeRole(appDb, a.admin, { userId: a.admin.id, role: "recruiter" })).rejects.toMatchObject({ kind: "invalid" });
    await expect(setActive(appDb, a.admin, { userId: a.admin.id }, false)).rejects.toMatchObject({ kind: "invalid" });
  });

  it("does not let a recruiter change roles", async () => {
    await expect(changeRole(appDb, a.recruiter, { userId: a.admin.id, role: "recruiter" })).rejects.toMatchObject({
      kind: "forbidden",
    });
  });

  it("changing a role signs the user out everywhere", async () => {
    await ownerDb.insert(authSessions).values({ sessionToken: crypto.randomUUID(), userId: a.recruiter.id, expires: new Date(Date.now() + 3600_000) });
    await changeRole(appDb, a.admin, { userId: a.recruiter.id, role: "agency_admin" });
    const sessions = await ownerDb.select().from(authSessions).where(eq(authSessions.userId, a.recruiter.id));
    expect(sessions).toHaveLength(0);
    await changeRole(appDb, a.admin, { userId: a.recruiter.id, role: "recruiter" });
  });

  it("deactivating a user signs them out and stops sign-in; reactivating restores it", async () => {
    await ownerDb.insert(authSessions).values({ sessionToken: crypto.randomUUID(), userId: a.recruiter.id, expires: new Date(Date.now() + 3600_000) });
    await setActive(appDb, a.admin, { userId: a.recruiter.id }, false);
    expect(await ownerDb.select().from(authSessions).where(eq(authSessions.userId, a.recruiter.id))).toHaveLength(0);
    expect(await findActiveUserByEmail(appDb, a.recruiter.email)).toBeNull();

    await setActive(appDb, a.admin, { userId: a.recruiter.id }, true);
    expect(await findActiveUserByEmail(appDb, a.recruiter.email.toUpperCase())).not.toBeNull();
    const audit = await asAgency(
      a.agency.id,
      sql`select action from audit_log where target_id = ${a.recruiter.id} and action in ('team.user_deactivated', 'team.user_reactivated')`,
    );
    expect(audit).toHaveLength(2);
  });

  it("rejects a malformed user id", async () => {
    await expect(changeRole(appDb, a.admin, { userId: "1 OR 1=1", role: "recruiter" })).rejects.toMatchObject({ kind: "invalid" });
  });

  it("listing the team is itself audited", async () => {
    await listTeam(appDb, a.admin);
    const rows = await ownerDb
      .execute(sql`select count(*)::int as n from audit_log where agency_id = ${a.agency.id} and action = 'team.viewed'`);
    expect((rows.rows[0] as { n: number }).n).toBeGreaterThan(0);
  });
});
