import type { z } from "zod";
import type { CurrentUser } from "./current-user";
import { forbidden, invalid } from "./errors";
import { can, type Permission } from "./permissions";

/** An agency user: every agency-side function needs one. */
export type AgencyActor = CurrentUser & { agencyId: string };

/** Checks the permission and that the actor belongs to an agency. */
export function requireAgency(actor: CurrentUser, permission: Permission): AgencyActor {
  if (!actor.agencyId || !can(actor.role, permission)) throw forbidden();
  return actor as AgencyActor;
}

/** Validates input, turning the first problem into a message for the user. */
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw invalid(result.error.issues[0]?.message ?? "Invalid input.");
  return result.data;
}

/** The audit actor for a signed-in user. */
export const userActor = (actor: CurrentUser) => ({ kind: "user" as const, userId: actor.id, role: actor.role });
