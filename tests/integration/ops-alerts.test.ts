import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { codeRuns, opsAlerts } from "@/db/schema";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { submitSession } from "@/lib/candidate-session";
import { checkSandbox, QUEUE_STUCK_SECONDS, REMIND_EVERY_MS } from "@/lib/ops-alerts";
import type { OutcomeEmail } from "@/lib/outcomes";
import { sandboxHealthy } from "@/lib/sandbox/remote-runner";
import { createSandboxHost } from "@/sandbox-host/server";
import { appDb, makeAgency, makeAssessment, ownerDb } from "../helpers/db";

/** Sandbox outage alerts (ADR 013). Synthetic data only. */

const TO = "ops@stickhire.example";
const MIN = 60_000;
const t0 = new Date("2026-12-10T10:00:00Z");
const at = (minutes: number) => new Date(t0.getTime() + minutes * MIN);

let sent: OutcomeEmail[] = [];
const mailer = async (e: OutcomeEmail) => {
  sent.push(e);
};
const check = (up: boolean, minutes: number) => checkSandbox(appDb, { probe: async () => up, mailer, to: TO, now: at(minutes) });

beforeEach(async () => {
  sent = [];
  await ownerDb.delete(opsAlerts);
  // Only this file's runs are in play.
  await ownerDb.update(codeRuns).set({ status: "error", finishedAt: new Date() }).where(sql`status in ('queued', 'running')`);
});

describe("sandbox host down", () => {
  it("says nothing about a blip, alerts once after 2 minutes, reminds hourly and says when it clears", async () => {
    await check(false, 0);
    await check(true, 1); // a blip: cleared before anyone was told
    expect(sent).toHaveLength(0);

    await check(false, 10);
    await check(false, 11);
    expect(sent).toHaveLength(0);
    expect(await check(false, 12)).toEqual([{ kind: "sandbox_host_down", event: "firing" }]);
    await check(false, 13);
    await check(false, 40);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("[StickHire] Sandbox host is not answering");

    await check(false, 12 + REMIND_EVERY_MS / MIN);
    expect(sent.map((e) => e.subject)).toEqual(["[StickHire] Sandbox host is not answering", "[StickHire] Still: Sandbox host is not answering"]);

    expect(await check(true, 80)).toEqual([{ kind: "sandbox_host_down", event: "resolved" }]);
    await check(true, 81);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.subject).toBe("[StickHire] Resolved: Sandbox host is not answering");
    expect(sent[2]!.text).toContain("after about 70 minute(s)");
    expect(sent.every((e) => e.to === TO)).toBe(true);
  });

  it("sends one email when two workers check at the same moment", async () => {
    await check(false, 0);
    await Promise.all([check(false, 3), check(false, 3), check(false, 3)]);
    expect(sent).toHaveLength(1);
  });

  it("only logs when no alert address is set (local development), and skips the host check without a sandbox host", async () => {
    await checkSandbox(appDb, { probe: async () => false, mailer: null, to: null, now: at(0) });
    const notices = await checkSandbox(appDb, { probe: async () => false, mailer: null, to: null, now: at(5) });
    expect(notices).toEqual([{ kind: "sandbox_host_down", event: "firing" }]);
    expect(sent).toHaveLength(0);
    expect(await checkSandbox(appDb, { probe: null, mailer, to: TO, now: at(10) })).toEqual([{ kind: "sandbox_host_down", event: "resolved" }]);
  });
});

describe("runs stuck in the queue", () => {
  it("alerts when a run has waited over 5 minutes, with counts only: no candidate, agency, run or code", async () => {
    const a = await makeAgency();
    const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id, { hiddenTests: "def test_hidden():\n    assert True\n" });
    const { token, candidateRef } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });
    if (started.status !== "started") throw new Error("expected started");
    await submitSession(appDb, token, started.resumeSecret, { solution: "SECRET_SOLUTION = 1", tests: "" });
    const [run] = await ownerDb.select().from(codeRuns).where(eq(codeRuns.sessionId, started.sessionId));

    const created = run!.createdAt;
    const opts = { probe: async () => true, mailer, to: TO };
    expect(await checkSandbox(appDb, { ...opts, now: new Date(created.getTime() + 4 * MIN) })).toEqual([]);
    const later = new Date(created.getTime() + (QUEUE_STUCK_SECONDS + 60) * 1000);
    expect(await checkSandbox(appDb, { ...opts, now: later })).toEqual([{ kind: "run_queue_stuck", event: "firing" }]);
    expect(sent[0]!.subject).toBe("[StickHire] Candidate test runs are stuck in the queue");
    expect(sent[0]!.text).toContain("Runs waiting: 1.");
    expect(sent[0]!.text).toContain("Longest wait: 6 minute(s).");

    const everything = JSON.stringify(sent);
    for (const value of [a.agency.id, a.agency.name, run!.id, started.sessionId, candidateRef, "SECRET_SOLUTION", token]) {
      expect(everything).not.toContain(value);
    }

    await ownerDb.update(codeRuns).set({ status: "passed", finishedAt: new Date() }).where(eq(codeRuns.id, run!.id));
    expect(await checkSandbox(appDb, { ...opts, now: new Date(later.getTime() + MIN) })).toEqual([{ kind: "run_queue_stuck", event: "resolved" }]);
  });

  it("the app role cannot delete alert state or read runs across agencies directly", async () => {
    await check(true, 0);
    await expect(appDb.delete(opsAlerts)).rejects.toThrow();
    const stats = await appDb.execute<{ queued: number }>(sql`select * from run_queue_stats(now())`);
    expect(Object.keys(stats.rows[0]!)).toEqual(["queued", "oldest_wait_seconds"]);
  });
});

describe("the sandbox host health check", () => {
  const server = createSandboxHost({ verifyKey: generateKeyPairSync("ed25519").publicKey, concurrency: 1, run: async () => ({ status: "passed", passCount: 1, failCount: 0, durationMs: 1, output: "" }) });
  afterAll(() => new Promise((r) => server.close(r)));

  it("is healthy when the host answers, and not when it is down", async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    expect(await sandboxHealthy(`http://127.0.0.1:${port}`)).toBe(true);
    expect(await sandboxHealthy("http://127.0.0.1:1")).toBe(false);
  });
});
