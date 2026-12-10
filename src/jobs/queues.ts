/**
 * Scheduled background jobs (pg-boss, on the same Postgres; see ADR 001).
 * Sandbox code runs do not use pg-boss: the code_runs row is the queue
 * (see claim_code_run() and ADR 005).
 *
 * The queues are created by the database owner during `pnpm db:migrate`
 * (scripts/migrate.ts). The app and the worker connect as the restricted
 * app role and can only add and work jobs, never change the queue tables.
 */
export const QUEUES = {
  /** Ends sessions whose time limit has passed and submits their saved work. Every minute. */
  finalizeSessions: "finalize-sessions",
  /** Deletes data past its retention period. Daily. */
  retention: "retention",
  /** Emails the outcome questions that are due. Daily at 08:00 London time. */
  outcomePrompts: "outcome-prompts",
  /** Works out scores for sessions the worker missed (it stopped mid-run). Every 5 minutes. */
  scoreRecovery: "score-recovery",
  /** Carries out pending erasure requests. Hourly; promised within 30 days. */
  erasure: "erasure",
  /** Checks the sandbox host and the run queue, and sends outage alerts (ADR 013). Every minute. */
  sandboxWatch: "sandbox-watch",
  /** Copies settled placements into the pool. Daily, only while pooling is on. */
  poolingCopy: "pooling-copy",
} as const;

export const PGBOSS_SCHEMA = "pgboss";
