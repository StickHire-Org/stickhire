import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { authSessions, users } from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { forbidden, invalid, notFound } from "./errors";
import { can, type Permission } from "./permissions";

/**
 * Managing an agency's team. The users table has no row-level security
 * (sign-in has to look users up before any agency is known), so every
 * query here filters on the actor's own agency_id. Tests in
 * tests/integration/team.test.ts check that one agency cannot see or
 * change another agency's users.
 */

/** Roles an agency admin can give. StickHire staff are created separately. */
const AGENCY_ROLES = ["agency_admin", "recruiter"] as const;

export const inviteInput = z.object({
  // Trim and lower-case first, then check it is an email address.
  email: z.string().trim().toLowerCase().pipe(z.email().max(320)),
  name: z.string().trim().max(200).optional(),
  role: z.enum(AGENCY_ROLES),
});

export const roleInput = z.object({
  userId: z.uuid(),
  role: z.enum(AGENCY_ROLES),
});

const userIdInput = z.object({ userId: z.uuid() });

export interface TeamMember {
  id: string;
  email: string;
  name: string | null;
  role: string;
  active: boolean;
}

/** Checks the permission and returns the actor's agency id. */
function requireAgency(actor: CurrentUser, permission: Permission): string {
  if (!actor.agencyId || !can(actor.role, permission)) throw forbidden();
  return actor.agencyId;
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw invalid(result.error.issues[0]?.message ?? "Invalid input.");
  return result.data;
}

export async function listTeam(database: Db, actor: CurrentUser): Promise<TeamMember[]> {
  const agencyId = requireAgency(actor, "team.view");
  return withAgency(database, agencyId, async (tx) => {
    const rows = await tx
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        deactivatedAt: users.deactivatedAt,
      })
      .from(users)
      .where(eq(users.agencyId, agencyId))
      .orderBy(asc(users.email));
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "team.viewed",
    });
    return rows.map(({ deactivatedAt, ...r }) => ({ ...r, active: deactivatedAt === null }));
  });
}

/**
 * Adds a user to the actor's agency. No email is sent: the new user signs
 * in from the sign-in page with a magic link to the address given here.
 */
export async function inviteUser(database: Db, actor: CurrentUser, input: unknown): Promise<{ id: string }> {
  const agencyId = requireAgency(actor, "team.manage");
  const { email, name, role } = parse(inviteInput, input);
  return withAgency(database, agencyId, async (tx) => {
    const existing = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    // Same message whether or not the address belongs to another agency,
    // so an admin cannot use this form to find out who is registered.
    if (existing.length > 0) throw invalid("This email address cannot be invited.");
    const [created] = await tx
      .insert(users)
      .values({ email, name: name || null, role, agencyId })
      .returning({ id: users.id });
    if (!created) throw new Error("Insert returned no row");
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "team.user_invited",
      targetType: "user",
      targetId: created.id,
      metadata: { role },
    });
    return created;
  });
}

export async function changeRole(database: Db, actor: CurrentUser, input: unknown): Promise<void> {
  const agencyId = requireAgency(actor, "team.manage");
  const { userId, role } = parse(roleInput, input);
  // Stops an admin from removing their own admin rights and locking the
  // agency out of its team settings.
  if (userId === actor.id) throw invalid("You cannot change your own role.");
  await withAgency(database, agencyId, async (tx) => {
    const updated = await tx
      .update(users)
      .set({ role })
      .where(and(eq(users.id, userId), eq(users.agencyId, agencyId)))
      .returning({ id: users.id });
    if (updated.length === 0) throw notFound("User not found.");
    // Sign the user out everywhere so the new role applies at once.
    await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "team.role_changed",
      targetType: "user",
      targetId: userId,
      metadata: { role },
    });
  });
}

export async function setActive(database: Db, actor: CurrentUser, input: unknown, active: boolean): Promise<void> {
  const agencyId = requireAgency(actor, "team.manage");
  const { userId } = parse(userIdInput, input);
  if (userId === actor.id) throw invalid("You cannot deactivate yourself.");
  await withAgency(database, agencyId, async (tx) => {
    const updated = await tx
      .update(users)
      .set({ deactivatedAt: active ? null : new Date() })
      .where(and(eq(users.id, userId), eq(users.agencyId, agencyId)))
      .returning({ id: users.id });
    if (updated.length === 0) throw notFound("User not found.");
    if (!active) await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: active ? "team.user_reactivated" : "team.user_deactivated",
      targetType: "user",
      targetId: userId,
    });
  });
}

/**
 * Finds an active user by email for sign-in. Returns null for unknown or
 * deactivated users. Not agency-scoped: used before anyone is signed in.
 */
export async function findActiveUserByEmail(database: Db, email: string) {
  const [user] = await database
    .select()
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()));
  if (!user || user.deactivatedAt) return null;
  return user;
}
