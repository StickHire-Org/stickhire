import { desc, eq } from "drizzle-orm";
import { withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { auditLog, users } from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { forbidden } from "./errors";
import { can } from "./permissions";

export interface AuditRow {
  id: number;
  occurredAt: Date;
  actorEmail: string | null;
  actorRole: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
}

/**
 * The most recent entries in the actor's agency audit log. Row-level
 * security limits this to the actor's agency. Reading the log is itself
 * recorded.
 */
export async function listAudit(database: Db, actor: CurrentUser, limit = 200): Promise<AuditRow[]> {
  if (!actor.agencyId || !can(actor.role, "audit.view")) throw forbidden();
  const agencyId = actor.agencyId;
  return withAgency(database, agencyId, async (tx) => {
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "audit.viewed",
    });
    return tx
      .select({
        id: auditLog.id,
        occurredAt: auditLog.occurredAt,
        actorEmail: users.email,
        actorRole: auditLog.actorRole,
        action: auditLog.action,
        targetType: auditLog.targetType,
        targetId: auditLog.targetId,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorUserId))
      .orderBy(desc(auditLog.id))
      .limit(limit);
  });
}
