import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeRuns, sessionFeatures } from "@/db/schema";
import { processNextRun } from "@/jobs/handlers";
import { inviteCandidate } from "@/lib/assessments";
import { startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { submitSession } from "@/lib/candidate-session";
import { HEADERS, MAX_CLOCK_SKEW_MS, MAX_REQUEST_BYTES, RUN_PATH, signRequest } from "@/lib/sandbox/remote-protocol";
import { remoteRunner, SandboxUnavailable } from "@/lib/sandbox/remote-runner";
import { runInSandbox, type SandboxInput, type SandboxResult } from "@/lib/sandbox/runner";
import { createSandboxHost, type SandboxHostOptions } from "@/sandbox-host/server";
import { appDb, makeAgency, makeAssessment, ownerDb } from "../helpers/db";

/** The remote sandbox runner (ADR 012). Synthetic code only. */

const keys = generateKeyPairSync("ed25519");
const OK: SandboxResult = { status: "passed", passCount: 1, failCount: 0, durationMs: 7, output: "ok" };
const INPUT: SandboxInput = { language: "python", solution: "x = 1", tests: "y = 2", hidden: false };

const servers: Server[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

async function host(options: Partial<SandboxHostOptions> = {}) {
  const server = createSandboxHost({ verifyKey: keys.publicKey, concurrency: 2, run: async () => OK, ...options });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return `${options.tls ? "https" : "http"}://${options.tls ? "localhost" : "127.0.0.1"}:${port}`;
}

/** A hand-built request, for the cases the real client never sends. */
function raw(url: string, body: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const req = request(new URL(RUN_PATH, url), { method: "POST", headers: { "content-type": "application/json", ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function signed(body: string, key: KeyObject = keys.privateKey, timestamp = String(Date.now()), nonce = randomBytes(18).toString("base64url")) {
  return {
    [HEADERS.timestamp]: timestamp,
    [HEADERS.nonce]: nonce,
    [HEADERS.signature]: signRequest(key, timestamp, nonce, body),
  };
}

describe("the sandbox host", () => {
  it("runs a signed request, and receives only the code: no run, session, agency or candidate ID", async () => {
    const seen: unknown[] = [];
    const url = await host({ run: async (input) => (seen.push(input), OK) });
    const result = await remoteRunner({ url, signingKey: keys.privateKey })({ ...INPUT, hidden: true });
    expect(result).toEqual(OK);
    expect(seen).toEqual([{ language: "python", solution: "x = 1", tests: "y = 2", hidden: true }]);
  });

  it("refuses a request signed with another key, as unavailable (the run goes back to the queue)", async () => {
    const url = await host();
    const other = generateKeyPairSync("ed25519").privateKey;
    await expect(remoteRunner({ url, signingKey: other })(INPUT)).rejects.toBeInstanceOf(SandboxUnavailable);
  });

  it("refuses a changed body, an old request and a replayed request", async () => {
    let runs = 0;
    const url = await host({ run: async () => (runs++, OK) });
    const body = JSON.stringify(INPUT);

    const headers = signed(body);
    expect(await raw(url, body.replace("x = 1", "import os"), headers)).toBe(401);

    const old = signed(body, keys.privateKey, String(Date.now() - MAX_CLOCK_SKEW_MS - 1_000));
    expect(await raw(url, body, old)).toBe(401);

    const once = signed(body);
    expect(await raw(url, body, once)).toBe(200);
    expect(await raw(url, body, once)).toBe(401);
    expect(runs).toBe(1);

    expect(await raw(url, body, {})).toBe(401);
  });

  it("refuses an oversized body before reading it, and a signed body that is not a valid run", async () => {
    const url = await host();
    const big = "x".repeat(MAX_REQUEST_BYTES + 1);
    expect(await raw(url, big, signed(big))).toBe(413);
    const bad = JSON.stringify({ ...INPUT, language: "ruby" });
    expect(await raw(url, bad, signed(bad))).toBe(400);
    const extra = JSON.stringify({ ...INPUT, sessionId: "00000000-0000-0000-0000-000000000000" });
    expect(await raw(url, extra, signed(extra))).toBe(400);
  });

  it("answers busy beyond its concurrency, which the worker treats as unavailable", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const url = await host({ concurrency: 1, run: async () => (await gate, OK) });
    const run = remoteRunner({ url, signingKey: keys.privateKey });
    const first = run(INPUT);
    await new Promise((r) => setTimeout(r, 100));
    await expect(run(INPUT)).rejects.toThrow(/busy/);
    release();
    expect(await first).toEqual(OK);
  });

  it("treats a host that is down as unavailable", async () => {
    await expect(remoteRunner({ url: "http://127.0.0.1:1", signingKey: keys.privateKey })(INPUT)).rejects.toBeInstanceOf(SandboxUnavailable);
  });

  describe("over TLS", () => {
    let dir: string;
    let tls: { cert: Buffer; key: Buffer };
    let ca: Buffer;

    beforeAll(() => {
      // A throwaway private CA and a host certificate for localhost, made for this test only.
      dir = mkdtempSync(path.join(tmpdir(), "stickhire-tls-"));
      const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
      run("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "1", "-subj", "/CN=Test CA");
      run("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "host.key", "-out", "host.csr", "-subj", "/CN=localhost");
      writeFileSync(path.join(dir, "san.cnf"), "subjectAltName=DNS:localhost\n");
      run("x509", "-req", "-in", "host.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "host.crt", "-days", "1", "-extfile", "san.cnf");
      tls = { cert: readFileSync(path.join(dir, "host.crt")), key: readFileSync(path.join(dir, "host.key")) };
      ca = readFileSync(path.join(dir, "ca.crt"));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("works when the worker trusts the private CA, and refuses a host it cannot verify", async () => {
      const url = await host({ tls });
      expect(await remoteRunner({ url, signingKey: keys.privateKey, ca })(INPUT)).toEqual(OK);
      // Without the CA, the host's certificate cannot be checked: nothing is sent.
      await expect(remoteRunner({ url, signingKey: keys.privateKey })(INPUT)).rejects.toBeInstanceOf(SandboxUnavailable);
    });
  });

  it("runs real code in the Docker sandbox through the host", async () => {
    const url = await host({ run: (input) => runInSandbox(input) });
    const result = await remoteRunner({ url, signingKey: keys.privateKey })({
      language: "python",
      solution: "def add(a, b):\n    return a + b\n",
      tests: "import unittest\nfrom solution import add\n\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n",
      hidden: false,
    });
    expect(result).toMatchObject({ status: "passed", passCount: 1, failCount: 0 });
  }, 60_000);
});

describe("the worker with a remote sandbox", () => {
  it("puts a run back in the queue, attempt given back, when the host is unavailable; then finishes it once the host is back", async () => {
    // Only this test's run is in play.
    await ownerDb.update(codeRuns).set({ status: "error", finishedAt: new Date() }).where(sql`status in ('queued', 'running')`);
    const a = await makeAgency();
    const { assessmentId } = await makeAssessment(a.agency.id, a.admin.id, { hiddenTests: "def test_hidden():\n    assert True\n" });
    const { token } = await inviteCandidate(appDb, a.recruiter, { assessmentId });
    const started = await startCandidateSession(appDb, token, { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });
    if (started.status !== "started") throw new Error("expected started");
    await submitSession(appDb, token, started.resumeSecret, { solution: "x = 1", tests: "" });
    const runOf = async () => (await ownerDb.select().from(codeRuns).where(eq(codeRuns.sessionId, started.sessionId)))[0]!;

    const down = remoteRunner({ url: "http://127.0.0.1:1", signingKey: keys.privateKey });
    for (let i = 0; i < 5; i++) await expect(processNextRun(appDb, down, 10)).rejects.toBeInstanceOf(SandboxUnavailable);
    expect(await runOf()).toMatchObject({ status: "queued", attempts: 0, claimedAt: null, output: null });

    const url = await host();
    expect(await processNextRun(appDb, remoteRunner({ url, signingKey: keys.privateKey }), 10)).toBe(true);
    expect(await runOf()).toMatchObject({ status: "passed", attempts: 1, passCount: 1 });
    expect(await ownerDb.select().from(sessionFeatures).where(eq(sessionFeatures.sessionId, started.sessionId))).toHaveLength(1);
  });

  it("lets only the claim that holds a run release it", async () => {
    const res = await appDb.execute<{ release_code_run: boolean }>(sql`select release_code_run(gen_random_uuid(), 1)`);
    expect(res.rows[0]!.release_code_run).toBe(false);
  });
});
