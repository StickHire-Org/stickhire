import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { assessmentLinks, assessmentSessions } from "@/db/schema";
import { createCandidateLink, openCandidateLink, revokeCandidateLink } from "@/lib/candidate-links";
import { appDb, asAgency, makeAgency, ownerDb } from "../helpers/db";

describe("candidate links", () => {
  let a: Awaited<ReturnType<typeof makeAgency>>;
  let b: Awaited<ReturnType<typeof makeAgency>>;

  beforeAll(async () => {
    a = await makeAgency();
    b = await makeAgency();
  });

  const newLink = (ttlHours?: number, now?: Date) =>
    createCandidateLink(
      appDb,
      a.recruiter,
      { assessmentId: crypto.randomUUID(), candidateRef: crypto.randomUUID(), ttlHours },
      now,
    );

  it("stores only a hash of the token, never the token itself", async () => {
    const { linkId, token } = await newLink();
    const [row] = await ownerDb.select().from(assessmentLinks).where(eq(assessmentLinks.id, linkId));
    expect(row?.tokenHash).toHaveLength(32);
    const dump = JSON.stringify(row, (_k, v) => (Buffer.isBuffer(v) ? v.toString("base64url") : v));
    expect(dump).not.toContain(token);
  });

  it("starts a session once, then resumes only with the resume secret", async () => {
    const { token } = await newLink();
    const first = await openCandidateLink(appDb, token, null);
    expect(first.status).toBe("started");
    if (first.status !== "started") return;

    // Someone else with the link, or a browser without the secret.
    expect((await openCandidateLink(appDb, token, null)).status).toBe("already_started");
    expect((await openCandidateLink(appDb, token, "wrong-secret-wrong-secret")).status).toBe("already_started");

    // The candidate's own browser after a refresh.
    expect(await openCandidateLink(appDb, token, first.resumeSecret)).toEqual({ status: "resumed", sessionId: first.sessionId });

    const sessions = await asAgency(a.agency.id, sql`select * from assessment_sessions where session_id = ${first.sessionId}`);
    expect(sessions).toHaveLength(1);
  });

  it("creates exactly one session when the link is opened twice at the same moment", async () => {
    const { token } = await newLink();
    const results = await Promise.all([openCandidateLink(appDb, token, null), openCandidateLink(appDb, token, null)]);
    expect(results.map((r) => r.status).sort()).toEqual(["already_started", "started"]);
  });

  it("will not start after expiry", async () => {
    const created = new Date("2026-01-01T09:00:00Z");
    const { token } = await newLink(1, created);
    const later = new Date("2026-01-01T10:00:01Z");
    expect((await openCandidateLink(appDb, token, null, later)).status).toBe("expired");
  });

  it("lets a started session resume after the link's expiry time", async () => {
    const created = new Date("2026-01-01T09:00:00Z");
    const { token } = await newLink(1, created);
    const started = await openCandidateLink(appDb, token, null, new Date("2026-01-01T09:59:00Z"));
    if (started.status !== "started") throw new Error("expected started");
    const resumed = await openCandidateLink(appDb, token, started.resumeSecret, new Date("2026-01-01T10:10:00Z"));
    expect(resumed.status).toBe("resumed");
  });

  it("reports a finished session as completed", async () => {
    const { token } = await newLink();
    const started = await openCandidateLink(appDb, token, null);
    if (started.status !== "started") throw new Error("expected started");
    await ownerDb.update(assessmentSessions).set({ endedAt: new Date() }).where(eq(assessmentSessions.sessionId, started.sessionId));
    expect((await openCandidateLink(appDb, token, started.resumeSecret)).status).toBe("completed");
  });

  it("refuses a revoked link", async () => {
    const { linkId, token } = await newLink();
    await revokeCandidateLink(appDb, a.recruiter, linkId);
    expect((await openCandidateLink(appDb, token, null)).status).toBe("revoked");
  });

  it("refuses unknown and malformed tokens", async () => {
    expect((await openCandidateLink(appDb, "a".repeat(43), null)).status).toBe("invalid");
    expect((await openCandidateLink(appDb, "short", null)).status).toBe("invalid");
  });

  it("another agency cannot revoke the link", async () => {
    const { linkId } = await newLink();
    await expect(revokeCandidateLink(appDb, b.admin, linkId)).rejects.toMatchObject({ kind: "not_found" });
  });

  it("validates input when creating a link", async () => {
    await expect(
      createCandidateLink(appDb, a.recruiter, { assessmentId: "nope", candidateRef: crypto.randomUUID() }),
    ).rejects.toMatchObject({ kind: "invalid" });
    await expect(
      createCandidateLink(appDb, a.recruiter, { assessmentId: crypto.randomUUID(), candidateRef: crypto.randomUUID(), ttlHours: 0 }),
    ).rejects.toMatchObject({ kind: "invalid" });
  });

  it("records creation, start and resume in the agency's audit log", async () => {
    const { linkId, token } = await newLink();
    const started = await openCandidateLink(appDb, token, null);
    if (started.status !== "started") throw new Error("expected started");
    await openCandidateLink(appDb, token, started.resumeSecret);
    const rows = await asAgency<{ action: string; actor_role: string }>(
      a.agency.id,
      sql`select action, actor_role from audit_log
          where target_id in (${linkId}, ${started.sessionId}) order by id`,
    );
    expect(rows).toEqual([
      { action: "candidate_link.created", actor_role: "recruiter" },
      { action: "candidate_link.started", actor_role: "candidate" },
      { action: "candidate_link.resumed", actor_role: "candidate" },
    ]);
  });
});
