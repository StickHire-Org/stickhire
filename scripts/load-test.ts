/**
 * Load test on SYNTHETIC data (ADR 011). Runs many candidate sessions at
 * once against a running server and worker, and reports:
 *
 * - latency per step (p50, p95, max) and HTTP status counts
 * - uptime: /api/health polled every second for the whole run
 * - time from submit to score (hidden tests run and features stored)
 * - cost per session, AI included, from prices YOU supply (none are built in)
 *
 * Sessions use Synthetic Agency A's demo assessment (pnpm db:seed). Links
 * are issued and started through the library (starting is a form action
 * in the app); every later step goes over HTTP, as a browser would.
 *
 * Usage:
 *   pnpm load:test                      # 20 sessions, 5 at a time
 *   LOAD_SESSIONS=50 LOAD_CONCURRENCY=10 pnpm load:test
 *
 * The server under test must run with RATE_LIMIT_RELAXED=true, or the
 * test measures the rate limits instead of the app. Never point it at
 * production: it writes sessions to the database it is given.
 *
 * Cost inputs (all optional; a cost is reported only when its prices are set):
 *   AI_PRICE_INPUT_PER_MTOK, AI_PRICE_OUTPUT_PER_MTOK  price per million tokens
 *   AI_CHARS_PER_TOKEN        characters per token, for the estimate (default 4)
 *   SANDBOX_PRICE_PER_HOUR    price of one hour of sandbox run time (wall clock)
 *   FIXED_PRICE_PER_MONTH, SESSIONS_PER_MONTH   fixed hosting spread over sessions
 *   PRICE_CURRENCY            label only (default "GBP")
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDb } from "@/db/client";
import { withAgency } from "@/db/agency-scope";
import { agencies, assessments, codeRuns, sessionFeatures, users } from "@/db/schema";
import { issueLink, startCandidateSession } from "@/lib/candidate-links";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import { resumeCookieName } from "@/app/(app)/a/[token]/resume-cookie";

// The seeded synthetic agency (scripts/seed-synthetic.ts). Not imported from
// there: importing that file would run the seed.
const AGENCY_NAME = "Synthetic Agency A";
const RECRUITER_EMAIL = "recruiter@agency-a.example";

const BASE_URL = process.env.LOAD_BASE_URL ?? process.env.AUTH_URL ?? "http://localhost:3000";
const SESSIONS = Number(process.env.LOAD_SESSIONS ?? 20);
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 5);
const SCORE_WAIT_MS = Number(process.env.LOAD_SCORE_WAIT_MS ?? 180_000);

const FAILING_TEST = `import unittest
from solution import order_total


class OrderTotalTest(unittest.TestCase):
    def test_ten_percent(self):
        self.assertEqual(order_total([50], 10), 45)
`;
const FIXED = `def order_total(prices, discount_percent):
    total = sum(prices)
    return round(total * (100 - discount_percent) / 100, 2)
`;
const PROMPTS = ["How should I round the result?", "Is there an edge case with an empty list?"];

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

const timings = new Map<string, number[]>();
const statuses = new Map<string, Map<number, number>>();

function record(step: string, ms: number, status: number) {
  if (!timings.has(step)) timings.set(step, []);
  timings.get(step)!.push(ms);
  if (!statuses.has(step)) statuses.set(step, new Map());
  const s = statuses.get(step)!;
  s.set(status, (s.get(status) ?? 0) + 1);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

function summarise(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, p50: Math.round(percentile(sorted, 50)), p95: Math.round(percentile(sorted, 95)), max: Math.round(sorted.at(-1) ?? 0) };
}

class Candidate {
  readonly cookie: string;
  aiInputChars = 0;
  aiOutputChars = 0;
  private history: string[] = [];

  constructor(
    readonly token: string,
    secret: string,
    private instructions: string,
  ) {
    this.cookie = `${resumeCookieName(token)}=${secret}`;
  }

  async call(step: string, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const started = performance.now();
    const res = await fetch(`${BASE_URL}/a/${this.token}${path}`, {
      method,
      headers: { cookie: this.cookie, origin: BASE_URL, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    record(step, performance.now() - started, res.status);
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // The page is HTML.
    }
    return { status: res.status, json };
  }

  /** Queues a run and polls until it finishes; records the whole round trip. */
  async run(files: { solution: string; tests: string }) {
    const started = performance.now();
    const { status, json } = await this.call("run.request", "POST", "/api/run", files);
    if (status !== 200) throw new Error(`run request ${status}`);
    const runId = (json as { runId: string }).runId;
    for (;;) {
      await new Promise((r) => setTimeout(r, 500));
      const poll = await this.call("run.poll", "GET", `/api/run/${runId}`);
      const run = poll.json as { status?: string } | null;
      if (run?.status && run.status !== "queued" && run.status !== "running") break;
      if (performance.now() - started > 120_000) throw new Error("run did not finish in 120s");
    }
    record("run.round_trip", performance.now() - started, 200);
  }

  async ask(message: string) {
    // What a real provider would be sent: the task instructions and the
    // whole conversation so far, plus the new message.
    this.aiInputChars += this.instructions.length + this.history.reduce((n, h) => n + h.length, 0) + message.length;
    const { status, json } = await this.call("assistant", "POST", "/api/assistant", { message });
    if (status !== 200) throw new Error(`assistant ${status}`);
    const reply = (json as { reply: string }).reply;
    this.aiOutputChars += reply.length;
    this.history.push(message, reply);
  }
}

async function session(c: Candidate) {
  const page = await c.call("page", "GET", "");
  if (page.status !== 200) throw new Error(`page ${page.status}`);
  const starter = { solution: "def order_total(prices, discount_percent):\n    return 0\n", tests: FAILING_TEST, notes: "" };
  await c.call("save", "POST", "/api/save", starter);
  const now = Date.now();
  const events = Array.from({ length: 200 }, (_, i) => ({
    type: "KEY" as const,
    t: now - (200 - i) * 150,
    cat: i % 10 === 0 ? ("delete" as const) : ("letter" as const),
    dwellMs: 80,
    flightMs: i === 0 ? null : 150,
    area: "editor" as const,
  }));
  await c.call("telemetry", "POST", "/api/telemetry", { events });
  await c.run({ solution: starter.solution, tests: FAILING_TEST });
  for (const p of PROMPTS) await c.ask(p);
  await c.run({ solution: FIXED, tests: FAILING_TEST });
  const done = await c.call("submit", "POST", "/api/submit", { solution: FIXED, tests: FAILING_TEST, notes: "Synthetic load test." });
  if (done.status !== 200) throw new Error(`submit ${done.status}`);
}

// ---------------------------------------------------------------------------
// Uptime
// ---------------------------------------------------------------------------

function watchHealth() {
  let checks = 0;
  let failures = 0;
  const latencies: number[] = [];
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const started = performance.now();
      checks += 1;
      try {
        const res = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(5_000) });
        if (res.status !== 200) failures += 1;
      } catch {
        failures += 1;
      }
      latencies.push(performance.now() - started);
      await new Promise((r) => setTimeout(r, 1_000));
    }
  })();
  return async () => {
    stopped = true;
    await loop;
    return { checks, failures, uptimePercent: checks ? Math.round(((checks - failures) / checks) * 10_000) / 100 : 0, latencyMs: summarise(latencies) };
  };
}

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------

function price(name: string): number | null {
  const v = process.env[name];
  if (v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
}

function costs(aiInputChars: number, aiOutputChars: number, sandboxMs: number, sessions: number) {
  const charsPerToken = price("AI_CHARS_PER_TOKEN") ?? 4;
  const inputTokens = aiInputChars / sessions / charsPerToken;
  const outputTokens = aiOutputChars / sessions / charsPerToken;
  const pIn = price("AI_PRICE_INPUT_PER_MTOK");
  const pOut = price("AI_PRICE_OUTPUT_PER_MTOK");
  const pSandbox = price("SANDBOX_PRICE_PER_HOUR");
  const pFixed = price("FIXED_PRICE_PER_MONTH");
  const perMonth = price("SESSIONS_PER_MONTH");
  const sandboxHours = sandboxMs / sessions / 3_600_000;

  const ai = pIn !== null && pOut !== null ? (inputTokens * pIn + outputTokens * pOut) / 1_000_000 : null;
  const sandbox = pSandbox !== null ? sandboxHours * pSandbox : null;
  const fixed = pFixed !== null && perMonth ? pFixed / perMonth : null;
  const parts = [ai, sandbox, fixed];
  return {
    currency: process.env.PRICE_CURRENCY ?? "GBP",
    perSession: {
      aiInputTokensEstimate: Math.round(inputTokens),
      aiOutputTokensEstimate: Math.round(outputTokens),
      charsPerToken,
      sandboxSeconds: Math.round(sandboxHours * 3_600 * 100) / 100,
      ai: ai === null ? "not computed: set AI_PRICE_INPUT_PER_MTOK and AI_PRICE_OUTPUT_PER_MTOK" : round(ai),
      sandbox: sandbox === null ? "not computed: set SANDBOX_PRICE_PER_HOUR" : round(sandbox),
      fixed: fixed === null ? "not computed: set FIXED_PRICE_PER_MONTH and SESSIONS_PER_MONTH" : round(fixed),
      total: parts.every((p) => p !== null) ? round(parts.reduce((a, b) => a! + b!, 0)!) : "not computed: some prices are missing",
    },
  };
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const owner = process.env.DATABASE_OWNER_URL;
  const app = process.env.DATABASE_URL;
  if (!owner || !app) throw new Error("DATABASE_URL and DATABASE_OWNER_URL must be set");
  if (process.env.DEPLOY_ENV === "production") throw new Error("Refusing to run against production.");
  const ownerConn = createDb(owner);
  const appConn = createDb(app);

  try {
    // Synthetic Agency A, its recruiter and its demo assessment.
    const [target] = await ownerConn.db
      .select({ agencyId: agencies.id, userId: users.id, assessmentId: assessments.id })
      .from(agencies)
      .innerJoin(users, and(eq(users.agencyId, agencies.id), eq(users.email, RECRUITER_EMAIL)))
      .innerJoin(assessments, eq(assessments.agencyId, agencies.id))
      .where(eq(agencies.name, AGENCY_NAME))
      .limit(1);
    if (!target) throw new Error("Synthetic Agency A not found: run pnpm db:seed first.");
    const instructions = (
      await ownerConn.db.execute<{ instructions: string }>(sql`
        select v.instructions from assessments a join task_template_versions v on v.id = a.template_version_id
        where a.id = ${target.assessmentId}`)
    ).rows[0]!.instructions;

    console.log(`Load test: ${SESSIONS} synthetic sessions, ${CONCURRENCY} at a time, against ${BASE_URL}`);
    const actor = { id: target.userId, role: "recruiter" as const, agencyId: target.agencyId, email: RECRUITER_EMAIL, name: null };
    const candidates: Candidate[] = [];
    const sessionIds: string[] = [];
    for (let i = 0; i < SESSIONS; i += 1) {
      const link = await withAgency(appConn.db, target.agencyId, (tx) =>
        issueLink(tx, actor, { assessmentId: target.assessmentId, candidateRef: crypto.randomUUID(), ttlHours: 2, timingSignalsEnabled: true }, new Date()),
      );
      const started = performance.now();
      const result = await startCandidateSession(appConn.db, link.token, { acknowledged: true, noticeVersion: NOTICE_VERSION, timingSignalsEnabled: true });
      record("start (library)", performance.now() - started, result.status === "started" ? 200 : 500);
      if (result.status !== "started") throw new Error(`start: ${result.status}`);
      candidates.push(new Candidate(link.token, result.resumeSecret, instructions));
      sessionIds.push(result.sessionId);
    }
    const stopHealth = watchHealth();
    const wallStarted = performance.now();
    const errors: string[] = [];
    let next = 0;
    const submittedAt = new Map<number, number>();
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, SESSIONS) }, async () => {
        while (next < candidates.length) {
          const i = next++;
          const started = performance.now();
          try {
            await session(candidates[i]!);
            record("session (whole)", performance.now() - started, 200);
            submittedAt.set(i, Date.now());
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
      }),
    );
    const wallMs = performance.now() - wallStarted;

    // Wait for the worker to run the hidden tests and store the features.
    const scoreStarted = Date.now();
    let scored = 0;
    while (Date.now() - scoreStarted < SCORE_WAIT_MS) {
      const rows = await ownerConn.db.select({ id: sessionFeatures.sessionId }).from(sessionFeatures).where(inArray(sessionFeatures.sessionId, sessionIds));
      scored = rows.length;
      if (scored >= submittedAt.size) break;
      await new Promise((r) => setTimeout(r, 1_000));
    }
    const scoreWaitMs = Date.now() - scoreStarted;
    const health = await stopHealth();

    const [sandbox] = await ownerConn.db
      .select({ ms: sql<number>`coalesce(sum(${codeRuns.durationMs}), 0)::int`, n: sql<number>`count(*)::int` })
      .from(codeRuns)
      .where(inArray(codeRuns.sessionId, sessionIds));
    const aiIn = candidates.reduce((n, c) => n + c.aiInputChars, 0);
    const aiOut = candidates.reduce((n, c) => n + c.aiOutputChars, 0);
    const completed = submittedAt.size;

    const report = {
      note: "Synthetic data only. Figures are from the machine this ran on; they are not production figures.",
      at: new Date().toISOString(),
      baseUrl: BASE_URL,
      sessions: SESSIONS,
      concurrency: CONCURRENCY,
      completed,
      errors,
      wallSeconds: Math.round(wallMs / 100) / 10,
      latencyMs: Object.fromEntries([...timings].map(([k, v]) => [k, summarise(v)])),
      statusCounts: Object.fromEntries([...statuses].map(([k, v]) => [k, Object.fromEntries(v)])),
      scoring: { scored, of: completed, lastScoredWithinSeconds: Math.round(scoreWaitMs / 100) / 10 },
      sandbox: { runs: sandbox?.n ?? 0, totalSeconds: Math.round((sandbox?.ms ?? 0) / 100) / 10 },
      uptime: health,
      assistant: {
        provider: "placeholder",
        caveat: "The assistant is a placeholder until a provider is chosen; its replies are fixed text, so real output tokens will differ.",
      },
      cost: costs(aiIn, aiOut, sandbox?.ms ?? 0, Math.max(completed, 1)),
    };

    mkdirSync("load-test-results", { recursive: true });
    const file = `load-test-results/${report.at.replace(/[:.]/g, "-")}.json`;
    writeFileSync(file, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    console.log(`Saved to ${file}`);
    if (errors.length > 0 || scored < completed || health.failures > 0) process.exitCode = 1;
  } finally {
    await ownerConn.pool.end();
    await appConn.pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
