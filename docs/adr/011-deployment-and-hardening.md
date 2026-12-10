# ADR 011: Deployment and hardening

- Status: Accepted for the code. **The deployment settings are a draft** for review by a data protection specialist before any real candidate data.
- Date: 2026-12-10
- Decided by: Maritha Miracle, CTO

## Context

Phases 1 to 6 built the product to run locally on synthetic data. Phase 7 makes it safe to deploy. It covers:

- where and how it is hosted
- what protects it from abuse
- what happens when a backup is restored after an erasure
- what keeps candidate code away from everything else

The compliance framework asks for these before launch:

- primary data in AWS London
- encryption in transit and at rest
- least-privilege cloud permissions
- a penetration test
- a breach procedure that reaches the agency without delay and meets the 72-hour duty to notify the ICO

**No cloud resources are created in this phase.** This ADR records the exact settings to use when they are.

## Decision

### 1. Hosting: AWS London only

**All data stays in AWS London (eu-west-2).** This covers:

- the database
- its backups and snapshots
- application and worker hosts
- the sandbox host
- logs
- email sending (Amazon SES in eu-west-2)

No replica, backup copy or log export goes to another region.

| Part | Setting |
|---|---|
| Database | Amazon RDS for PostgreSQL 16, Multi-AZ, in private subnets with no public address |
| Encryption at rest | Storage, snapshots and automated backups encrypted with a customer-managed KMS key in eu-west-2 |
| Backups | Automated backups kept **35 days** (the maximum), with point-in-time recovery. Manual snapshots only for a named reason, deleted within 35 days. No cross-region copy |
| Encryption in transit | TLS 1.2+ at the load balancer (ACM certificate). The app connects to RDS with `sslmode=verify-full` and the RDS CA bundle; `rds.force_ssl = 1`. SMTP to SES uses TLS |
| Web app | A container service behind an Application Load Balancer, in private subnets. Only the load balancer is public |
| Worker | A separate container service with database access and no inbound ports. It sends candidate code to the sandbox host and has no Docker (ADR 012) |
| Sandbox host | Its own instance in a private subnet, used for nothing else, with Docker and gVisor. It accepts connections on its port only from the worker's security group. No route to RDS, and no egress except its log endpoint. Instance type and size to choose with the load test |
| Secrets | AWS Secrets Manager in eu-west-2: `AUTH_SECRET`, the database passwords and `POOLING_KEY`, each readable only by the service that needs it |
| Logs | CloudWatch Logs in eu-west-2, kept 30 days. Logs carry IDs, never names, emails or tokens (`src/lib/log.ts`) |

**Least-privilege IAM.**

- Each service has its own role.
- The web app may read its two secrets and write its log group. Nothing else.
- The worker may read its secrets, write its log group and send email through SES from the StickHire domain.
- The sandbox host's role may write its log group, and nothing more.
- No role can read backups or snapshots, change KMS keys, or create IAM users.
- People sign in through IAM Identity Center with MFA. Production access is break-glass and logged in CloudTrail.

**The database roles stay as they are (ADR 002).**

- The app and the worker connect as `stickhire_app`, which row-level security always applies to.
- Only the migration step uses the owner role.

**The AI assistant provider is an open data-transfer risk.** It is still a labelled placeholder (ADR 005). Before a real provider is connected, record these in the compliance framework and the agency contracts:

- where it processes prompts
- that prompts are not used for training
- the transfer mechanism, if prompts leave the UK

Until then, **nothing leaves AWS London**. If the chosen provider cannot keep prompts in the UK, that is a restricted transfer and needs a transfer risk assessment first.

### 2. The sandbox host

In production, candidate code runs on a **separate host** that is used for nothing else:

- **No database credentials.** It cannot reach the database: its security group has no route to RDS.
- **No secrets in its environment.** It holds no `AUTH_SECRET`, no pooling key and no SMTP credentials. It refuses to start with any of them (ADR 012). The one exception is its TLS key, kept as a root-only file, not in the environment (ADR 012).
- **No outbound network.** Its security group allows no egress except to its log endpoint. Containers run with `--network none` on top of that. Images are pulled at deploy time, by digest, not at run time.
- **CPU, memory and time limits** per run, as in ADR 005: 15 seconds, 256 MB with no swap, 1 CPU, 64 processes, 64 open files and 64 KB of output.
- **gVisor (`runsc`) is required.** Each run's container gets a user-space kernel, so a container escape lands in gVisor and not on the host kernel. The sandbox host refuses to start on a deployed server (`DEPLOY_ENV` set) unless `SANDBOX_RUNTIME=runsc` and Docker reports the `runsc` runtime (`sandboxProblems()` in `src/lib/sandbox/runner.ts`, unit-tested). Until ADR 012 this check was in the worker. Local development and CI use plain Docker.
- **Images are pinned by digest** in `src/lib/sandbox/languages.ts`. `pnpm sandbox:pull` pulls exactly those.

**The remote runner is built: see [ADR 012](012-remote-sandbox-runner.md).**

- The worker sends each run to the sandbox host over HTTPS, signed with a key the sandbox host can only verify.
- The sandbox host takes code and returns results. It never sees a database row, a session ID or a candidate reference.
- A deployed worker refuses to start without the sandbox host, so it never runs candidate code itself.
- What remains for production is creating the machines, security groups, private CA and certificates.

### 3. Abuse limits

**Rate limits live in Postgres** (`rate_limits`, `src/lib/rate-limit.ts`). They are fixed-window counters with an atomic upsert, so they hold across every app instance without Redis.

| Limit | Per | Allowed |
|---|---|---|
| Sign-in emails | email address | 5 per 15 minutes |
| Sign-in requests | IP | 30 per hour |
| Opening or starting a candidate link | IP | 60 per 10 minutes |
| Candidate workspace API | link | 240 per minute |
| Candidate workspace API | IP | 600 per minute |
| Outcome email page | IP | 30 per 10 minutes |
| CSP reports | IP | 60 per minute |

- **IPs are never stored.** The key is an HMAC-SHA256 under a key derived from `AUTH_SECRET` (HKDF, label `rate-limit`). Without the secret, a stored key can't be matched to an address by trying every IPv4 address.
- **Rows are deleted on a timer.** The daily retention job deletes rows older than a day.
- **The client IP comes only from the trusted proxy header.** That is `TRUSTED_IP_HEADER` (on AWS, `x-forwarded-for`), and the value used is its **last** entry. The load balancer appends that entry, so a client can't forge it.
  - If the header is not set, IP limits are skipped. Per-email and per-link limits still apply.
  - A deployed server refuses to start without the header setting.
- **Over the limit:** sign-in shows "Too many sign-in requests", candidate pages show a "too many requests" page, and the API returns 429.
- **Tests:** `RATE_LIMIT_RELAXED=true` multiplies every limit by 100 for the end-to-end tests. A deployed server refuses to start with it.

**Sandbox cap per agency.**

- `claim_code_run(max_per_agency)` won't claim a run for an agency that already has `MAX_RUNS_PER_AGENCY` running (default 2).
- One busy agency can't take every runner.
- Claims are serialised with a transaction-level advisory lock, so the cap holds with several workers.

### 4. Safe to repeat: scoring, runs and emails

A worker can crash at any point. Every job can be retried without double effects:

- **Stuck runs are requeued.**
  - A submission run (hidden tests) that has been "running" for over 5 minutes goes back to the queue, up to 3 attempts, then is marked as an error.
  - Each claim bumps `attempts`, and the worker writes a result only if the run is still running *under its own attempt*.
  - A late result from a worker that was presumed dead is dropped: no second set of features, and no second telemetry events.
- **Missed scores are recovered.** Every 5 minutes, the `score-recovery` job finds sessions that ended more than 2 minutes ago, have no stored features and have no run queued or running. It scores them from their latest submission run.
  - `storeSessionFeatures` inserts once per session (a unique key), so running recovery alongside the normal path, or twice, stores one score.
  - An integration test runs it concurrently and repeatedly.
- **Outcome emails** are sent inside the transaction that records them, after a unique insert. A second job instance waits on the row and then finds it taken, so no email goes twice (tested).
  - **The remaining risk:** if the database commit fails *after* the mail server accepted the email, the record is rolled back and tomorrow's run sends it again.
  - That is one duplicate reminder in a rare failure, never a missed one. It is accepted.

### 5. Backups and erasure

**Backups keep deleted data for up to 35 days.** An erasure removes the data from the live database at once, but it stays in backups until they expire. The candidate notice (draft-4) and the erasure page say so.

**Restoring a backup must not bring erased data back.** The restore procedure re-applies erasures:

- When a request is carried out, a **restore code** is kept: HMAC-SHA256 of the agency ID and candidate reference under a key derived from `AUTH_SECRET` (label `erasure-restore-code`).
  - It is not the candidate reference, and it can't be turned back into one.
  - It is kept for **40 days**: the 35-day backup period plus 5. The daily retention job then deletes it.
  - The app role can't read or change it.
- **Before restoring:** `pnpm erasure:restore export <file>` writes the codes and request dates. The candidate reference is not in the file.
- **After restoring:** `pnpm erasure:restore reapply <file>`.
  - It recomputes each remaining candidate reference's code in the restored database.
  - For a match, it erases that reference again.
  - Every code and request is put back, so a second, older restore can be handled too.
  - It is safe to run twice. The integration tests cover a simulated restore.
- The steps are in the [runbook](../ops/runbook.md).

The code depends on `AUTH_SECRET`. If that secret is rotated, codes made before the rotation no longer match. The runbook says to export restore codes before rotating it.

### 6. Browser security headers

**Content Security Policy.**

- App pages get a strict policy with a fresh nonce per request: `script-src 'self' 'nonce-…' 'strict-dynamic'` and a nonced `style-src`.
- Marketing pages are static and keep a fixed policy that allows inline styles and scripts. They have no forms and no user data.
- Every page gets `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'` and `form-action 'self'`.
- Violations are reported to `/api/csp-report`, which logs:
  - the directive
  - the blocked origin
  - the page path, with tokens masked (`/a/[token]`)

**Rollout.** `CSP_MODE` defaults to `report-only`.

1. Deploy in report-only mode.
2. Read the `csp.violation` logs and fix the causes.
3. When a week passes with none, set `CSP_MODE=enforce`.

In this phase:

- the end-to-end suite fails any test that triggers a violation
- it passes in both modes
- a sanity test proves the detector sees a real violation

**HSTS** starts at `max-age=300` (5 minutes) and is sent only over HTTPS. The ramp is in the runbook:

1. A day at 300.
2. A week at 86400.
3. Then 31536000.

`includeSubDomains` and `preload` are added only when every subdomain serves HTTPS.

### 7. Start-up checks and logs

A deployed server (`DEPLOY_ENV=staging` or `production`) refuses to start unless:

- `AUTH_URL` uses https
- the database URL has `sslmode=verify-full`
- SMTP uses TLS
- `TRUSTED_IP_HEADER` is set
- `RATE_LIMIT_RELAXED` is off
- the pooling key is valid when pooling is on

Error messages name the setting, never its value.

**Logs are JSON lines** through `src/lib/log.ts`. Error messages are redacted:

- emails
- Postgres row details
- long tokens

IDs are kept.

### 8. Dependencies

`nodemailer` is upgraded to 10.6.6. That is above every patched version in the GitHub advisories for the package; the highest affected range is below 10.1.4. Sign-in emails are tested end to end after the upgrade.

**CI fails on any high or critical advisory** (`pnpm audit:check`). An exception goes in `security/audit-exceptions.json` and needs:

- the advisory ID
- a reason of at least 20 characters
- an expiry date no more than 90 days ahead

An expired exception fails CI.

### 9. Load test

`pnpm load:test` runs synthetic candidate sessions against a running server and worker. It reports:

- latency per step
- HTTP status counts
- uptime from polling `/api/health`
- time to score
- cost per session

Cost includes the AI assistant, measured in characters sent and received and turned into estimated tokens.

**No prices are built in.** Each cost line is computed only from prices supplied to the run. Without prices, it says "not computed". Results are machine-specific and are not committed.

## Options rejected

1. **Create the AWS resources now.** No real data may be processed before the DPIA, and a live environment costs money and needs monitoring. The settings are recorded instead.
2. **Rate limits in Redis.** One more service to run and secure. Postgres handles the counter load at pilot scale.
3. **Raw IPs in the rate-limit table.** An IP address is personal data. A keyed hash does the job.
4. **Firecracker microVMs instead of gVisor.** Stronger isolation, much more to operate. gVisor plus a separate host with no credentials is enough for pilot scale. Revisit at volume.
5. **One CSP for every page.** The marketing pages would need nonces and become dynamic, for no security gain on pages without user data.
6. **Enforcing the CSP straight away.** One missed inline style would break a page in production. Report-only first.

## Not done

- **No cloud resources exist.** No backups exist yet; 35 days is the setting to apply.
- **The sandbox host machine.** The remote runner is built (ADR 012), but the machine, its security groups and the private CA don't exist yet.
- **The AI assistant provider** is not chosen. It is an open data-transfer risk.
- **The penetration test** is scoped ([pentest scope pack](../ops/pentest-scope.md)), not booked. No supplier has been contacted.
- **The DPIA** is not done. All new documents are drafts for a data protection specialist.
- **A WAF** in front of the load balancer is not configured. Consider it with the penetration test results.
