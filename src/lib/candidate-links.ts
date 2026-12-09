import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { assessmentLinks, assessmentSessions } from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { forbidden, invalid, notFound } from "./errors";
import { can } from "./permissions";

/**
 * Candidate access by single-use link. Candidates have no account and
 * StickHire never stores their email address: the agency sends the link.
 *
 * - The token is 32 random bytes (256 bits). Only its SHA-256 hash is
 *   stored, so a database leak does not reveal working links. A fast hash
 *   is enough because the token is random, not a guessable password.
 * - A link can start a session once. Starting returns a separate resume
 *   secret for the candidate's browser to keep (Phase 3 puts it in a
 *   cookie), so a refresh or dropped connection resumes the same session.
 *   Anyone else holding the link cannot start a second session.
 * - Expiry stops new starts. It does not cut off a session in progress.
 * - The agency can revoke a link and issue a new one, for example after a
 *   lost connection on a different device or as a reasonable adjustment.
 */

export const DEFAULT_LINK_TTL_HOURS = 72;

const TOKEN_BYTES = 32;

export function newToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

export const createLinkInput = z.object({
  assessmentId: z.uuid(),
  candidateRef: z.uuid(),
  ttlHours: z.number().int().min(1).max(24 * 30).default(DEFAULT_LINK_TTL_HOURS),
});

export async function createCandidateLink(
  database: Db,
  actor: CurrentUser,
  input: unknown,
  now = new Date(),
): Promise<{ linkId: string; token: string; expiresAt: Date }> {
  if (!actor.agencyId || !can(actor.role, "candidates.invite")) throw forbidden();
  const parsed = createLinkInput.safeParse(input);
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "Invalid input.");
  const { assessmentId, candidateRef, ttlHours } = parsed.data;
  const agencyId = actor.agencyId;

  const token = newToken();
  const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000);
  return withAgency(database, agencyId, async (tx) => {
    const [link] = await tx
      .insert(assessmentLinks)
      .values({ agencyId, assessmentId, candidateRef, tokenHash: hashToken(token), expiresAt, createdBy: actor.id })
      .returning({ id: assessmentLinks.id });
    if (!link) throw new Error("Insert returned no row");
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "candidate_link.created",
      targetType: "assessment_link",
      targetId: link.id,
      metadata: { ttlHours },
    });
    // The token is returned once, to be put in the link. It is not stored.
    return { linkId: link.id, token, expiresAt };
  });
}

export async function revokeCandidateLink(database: Db, actor: CurrentUser, linkId: string): Promise<void> {
  if (!actor.agencyId || !can(actor.role, "candidates.invite")) throw forbidden();
  if (!z.uuid().safeParse(linkId).success) throw invalid("Invalid link id.");
  const agencyId = actor.agencyId;
  await withAgency(database, agencyId, async (tx) => {
    const updated = await tx
      .update(assessmentLinks)
      .set({ revokedAt: new Date() })
      .where(and(eq(assessmentLinks.id, linkId), isNull(assessmentLinks.revokedAt)))
      .returning({ id: assessmentLinks.id });
    if (updated.length === 0) throw notFound("Link not found.");
    await recordAudit(tx, {
      actor: { kind: "user", userId: actor.id, role: actor.role },
      agencyId,
      action: "candidate_link.revoked",
      targetType: "assessment_link",
      targetId: linkId,
    });
  });
}

export type OpenLinkResult =
  | { status: "started"; sessionId: string; resumeSecret: string }
  | { status: "resumed"; sessionId: string }
  | { status: "invalid" | "revoked" | "expired" | "already_started" | "completed" };

/**
 * What happens when a candidate opens their link.
 *
 * resumeSecret is the value returned by a previous "started" result, if
 * the browser has one. Every outcome other than "invalid" is written to
 * the agency's audit log when it changes something.
 */
export async function openCandidateLink(
  database: Db,
  token: string,
  resumeSecret: string | null,
  now = new Date(),
): Promise<OpenLinkResult> {
  if (token.length < 20 || token.length > 100) return { status: "invalid" };

  // The one lookup that runs before the agency is known.
  const found = await database.execute<{ link_id: string; agency_id: string }>(
    sql`select link_id, agency_id from find_assessment_link(${hashToken(token)})`,
  );
  const match = found.rows[0];
  if (!match) return { status: "invalid" };

  return withAgency(database, match.agency_id, async (tx) => {
    // FOR UPDATE: if two requests open the same link at once, the second
    // waits and then sees the link as already started.
    const [link] = await tx
      .select()
      .from(assessmentLinks)
      .where(eq(assessmentLinks.id, match.link_id))
      .for("update");
    if (!link) return { status: "invalid" } as const;
    if (link.revokedAt) return { status: "revoked" } as const;

    if (!link.startedAt) {
      if (now > link.expiresAt) return { status: "expired" } as const;
      const [session] = await tx
        .insert(assessmentSessions)
        .values({
          agencyId: link.agencyId,
          candidateRef: link.candidateRef,
          assessmentId: link.assessmentId,
          startedAt: now,
        })
        .returning({ sessionId: assessmentSessions.sessionId });
      if (!session) throw new Error("Insert returned no row");
      const secret = newToken();
      await tx
        .update(assessmentLinks)
        .set({ startedAt: now, sessionId: session.sessionId, resumeHash: hashToken(secret) })
        .where(eq(assessmentLinks.id, link.id));
      await recordAudit(tx, {
        actor: { kind: "candidate" },
        agencyId: link.agencyId,
        action: "candidate_link.started",
        targetType: "assessment_session",
        targetId: session.sessionId,
      });
      return { status: "started", sessionId: session.sessionId, resumeSecret: secret } as const;
    }

    // Already started: only the browser holding the resume secret may continue.
    const [session] = await tx
      .select({ endedAt: assessmentSessions.endedAt })
      .from(assessmentSessions)
      .where(eq(assessmentSessions.sessionId, link.sessionId!));
    if (session?.endedAt) return { status: "completed" } as const;
    if (!resumeSecret || !link.resumeHash || !timingSafeEqual(hashToken(resumeSecret), link.resumeHash)) {
      return { status: "already_started" } as const;
    }
    await recordAudit(tx, {
      actor: { kind: "candidate" },
      agencyId: link.agencyId,
      action: "candidate_link.resumed",
      targetType: "assessment_session",
      targetId: link.sessionId!,
    });
    return { status: "resumed", sessionId: link.sessionId! } as const;
  });
}
