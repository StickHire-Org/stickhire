import type { Tx } from "@/db/agency-scope";
import { auditLog, type UserRole } from "@/db/schema";

/**
 * Audit actions in use. Reads of candidate data ("viewed") are logged as
 * well as changes, so an agency can answer "who saw what".
 */
export type AuditAction =
  | "agency.created"
  | "auth.signed_in"
  | "auth.signed_out"
  | "team.viewed"
  | "team.user_invited"
  | "team.role_changed"
  | "team.user_deactivated"
  | "team.user_reactivated"
  | "audit.viewed"
  | "settings.updated"
  | "job_role.created"
  | "job_role.viewed"
  | "job_role.archived"
  | "task_template.created"
  | "task_template.version_created"
  | "assessment.created"
  | "assessment.closed"
  | "candidate_link.created"
  | "candidate_link.reissued"
  | "candidate_link.started"
  | "candidate_link.resumed"
  | "candidate_link.revoked"
  | "session.submitted"
  | "session.time_expired"
  | "retention.purged"
  | "candidate_report.viewed"
  | "role_report.viewed"
  | "review_queue.viewed"
  | "rubric.marked"
  | "flag.reviewed"
  | "placement.recorded"
  | "placement.start_date_corrected"
  | "placement_outcome.recorded"
  | "outcome_prompt.sent"
  | "outcomes.viewed"
  | "outcomes.reports_given_viewed"
  | "erasure.requested"
  | "erasure.completed"
  | "erasure.reapplied"
  | "erasure_requests.viewed"
  | "erasure_requests.overview_viewed"
  | "pooling.copied"
  | "pooled_report.viewed"
  | "pooling_settings.changed";

export type AuditActor =
  | { kind: "user"; userId: string; role: UserRole }
  | { kind: "candidate" }
  | { kind: "system" };

export interface AuditEntry {
  actor: AuditActor;
  /** The agency this entry belongs to, or null for StickHire staff and system actions. */
  agencyId: string | null;
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  /** Short IDs and counts only. Never names, emails or candidate content. */
  metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Appends one entry. Call it inside the same transaction as the action it
 * records, so the action and its audit entry succeed or fail together.
 */
export async function recordAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    agencyId: entry.agencyId,
    actorUserId: entry.actor.kind === "user" ? entry.actor.userId : null,
    actorRole: entry.actor.kind === "user" ? entry.actor.role : entry.actor.kind,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    metadata: entry.metadata ?? null,
  });
}
