# StickHire

Telemetry and AI-fraud assessment for boutique UK tech recruitment agencies. Candidates complete a sandboxed technical task. StickHire produces a transparent work score, a separate AI-collaboration score, and integrity flags for human review. After a hire, it records whether the person survives the agency's rebate window, and uses those outcomes to calibrate scoring over time.

## Status

Phases 1 to 7 are built:

- **Phase 1, foundation:** schema and migrations, staff sign-in by magic link, roles, agency isolation and the audit log.
- **Phase 2, agency flow:** job roles, versioned task templates with rubrics, assessments, candidate invites by single-use link, the candidate notice and agency settings.
- **Phase 3, sandbox and telemetry:** the candidate workspace (code, tests, AI assistant, timer, submit), test runs in a locked-down Docker sandbox, browser telemetry (timing and counts only), deadlines and retention deletion.
- **Phase 4, scoring and integrity:** rules-based work and AI-collaboration scores, integrity flags for human review, recruiter marking, a candidate notes box, and printable reports for agency staff (ADR 008).
- **Phase 5, outcome loop:** recording placements, outcome emails at the end of the rebate window (and optionally day 30) with a link that records nothing until a button is pressed, outcome and start-date corrections, deletion 12 months after the window ends, and "reports given" (ADR 009).
- **Phase 6, pooling and protection:** pseudonymous pooled calibration records with a keyed agency code (key outside the database), a staff-only pooled report shown only above its thresholds, erasure requests carried out within the hour (promised within 30 days), an agency setting for keeping assessments and scores (default 24 months, minimum 12), and a 24-month audit log (ADR 010). Pooling is off unless `POOLING_ENABLED=true`.
- **Phase 7, hardening:** rate limits (hashed IPs, deleted daily), a nonce-based Content Security Policy (report-only until switched to enforce) and HSTS, gVisor required for the sandbox on a deployed server, images pinned by digest, a per-agency sandbox cap, retried runs and scoring that are safe to repeat, erasures re-applied after a backup restore, start-up checks for deployed servers, logs without personal data, a dependency audit in CI, and a load test (ADR 011). The deployment settings, runbook, breach procedure and penetration test scope are drafts; no cloud resources exist yet.

Since Phase 7: **the remote sandbox runner** (ADR 012). Candidate code runs on a separate sandbox host (`pnpm sandbox:serve`) that holds no secrets in its environment. The worker signs each request with an Ed25519 key the host can only verify, over HTTPS with a private CA. While the host is down, runs wait in the queue, and `OPS_ALERT_EMAIL` gets an email if the host is down for 2 minutes or a run waits more than 5 (ADR 013).

See [docs/BUILD_LOG.md](docs/BUILD_LOG.md) for what is done and what is not.

**Prototype. Synthetic data only** until a DPIA is complete.

## Ground rules

- The agency is the data controller; StickHire is the processor.
- No solely automated hiring decisions. Integrity flags go to a human reviewer and never lower a score automatically.
- Synthetic data only until a DPIA is complete. All seed data is labelled as synthetic.
- No secrets in the repository.

## Run it locally

Needs Node 22, pnpm 9 and Docker.

```sh
pnpm install
cp .env.example .env              # then set AUTH_SECRET: openssl rand -base64 32
docker compose up -d --wait       # Postgres 16 on port 5433, Mailpit on 8025
pnpm db:migrate
pnpm db:seed                      # synthetic agencies A and B
pnpm dev                          # the web app
pnpm worker                       # in a second terminal: runs candidates' tests in Docker, ends timed-out sessions, deletes expired data
```

Locally the worker runs Docker itself. To try the separate sandbox host as in production (ADR 012), run `pnpm sandbox:keys`, then:

- start the host in a terminal without the app's settings: `SANDBOX_VERIFY_KEY=… pnpm sandbox:serve`
- start the worker with `SANDBOX_URL=http://127.0.0.1:8443 SANDBOX_SIGNING_KEY=… pnpm worker`

The end-to-end tests always run this way.

Open http://localhost:3000 for the marketing landing page, and http://localhost:3000/signin to sign in as `admin@agency-a.example`. The sign-in email arrives in Mailpit at http://localhost:8025.

To try the candidate flow: open **Roles**, then *Synthetic role: Backend Engineer*, and press **Invite candidate**. Open the link it shows in a private browser window to see the candidate notice, then start the task: a Python function with a bug. **Run tests** needs `pnpm worker` running. The AI assistant is a labelled placeholder until a provider is chosen.

After the candidate submits, the role page shows **View report** next to them. The report starts with "Prototype rules, not validated. A person makes the decision." The work score stays *incomplete* until you mark the criteria a recruiter marks. Flags, if any, are listed under **Flags to review**.

To try the outcome loop: on the candidate's report, record a placement with a start date more than 90 days ago. Run `pnpm outcomes:send` (the worker does this daily at 08:00 London time), open the email in Mailpit, and answer with a button. **Outcomes** shows the answer and the agency's "reports given". The rebate window and day-30 emails are in **Settings**.

To try erasure: as an agency admin, open **Erasure** and enter a candidate reference, then run `pnpm erasure:run` (the worker does this hourly). To try pooling, set `POOLING_ENABLED=true` and a `POOLING_KEY` (`openssl rand -base64 32`) in `.env`; the **Pooled report** (StickHire staff) shows nothing until at least 5 agencies and 30 placements qualify.

To run the load test (synthetic sessions; needs the app and the worker running, with `RATE_LIMIT_RELAXED=true` on the app): `LOAD_BASE_URL=http://localhost:3000 pnpm load:test`. It prints latency per step, uptime, time to score and cost per session, and saves the report in `load-test-results/` (not committed). Costs are computed only from prices you supply; see the script's header.

Synthetic accounts: `admin@agency-a.example`, `recruiter@agency-a.example`, the same for `agency-b`, and `staff@stickhire.example` (StickHire staff, no agency access).

To add a real agency later (after the DPIA): `pnpm create-agency --name "Name" --admin-email admin@agency.example`.

## Tests

```sh
pnpm lint && pnpm typecheck
pnpm test                         # unit and integration tests (resets the stickhire_test database)
pnpm build && pnpm test:e2e       # browser tests against the seeded synthetic data; starts the app, the sandbox host and the worker
```

The integration tests include real sandbox runs, so Docker must be running. The first run pulls `python:3.12-alpine` and `node:22-alpine`, pinned by digest in `src/lib/sandbox/languages.ts` (`pnpm sandbox:pull`).

On macOS 12, Playwright's own Chromium is not available. Use the installed Google Chrome: `PW_CHANNEL=chrome pnpm test:e2e`.

The end-to-end tests fail on any Content Security Policy violation. To check the enforced policy: `CSP_MODE=enforce PW_CHANNEL=chrome pnpm test:e2e`.

CI (GitHub Actions) runs all of these on every push and pull request, after `pnpm audit:check`, which fails on any high or critical advisory without a dated exception in `security/audit-exceptions.json`.

## How it fits together

| Path | What it is |
|---|---|
| `src/db/schema.ts` | Tables, from *Product Architecture and Data Schema* |
| `drizzle/` | SQL migrations. The `_security.sql` files are hand-written: row-level security, grants, the append-only tables and the database functions |
| `src/db/agency-scope.ts` | `withAgency()`: every read or write of agency data goes through it |
| `src/lib/permissions.ts` | What each role may do, in one table |
| `src/lib/audit.ts` | Writes to the audit log |
| `src/lib/team.ts` | Adding users, changing roles, deactivating |
| `src/lib/candidate-links.ts` | Candidate access by single-use link: view the notice, start, resume |
| `src/lib/candidate-notice.ts` | The candidate notice text (draft) and its version |
| `src/lib/job-roles.ts`, `assessments.ts`, `task-templates.ts`, `agency-settings.ts` | The agency flow |
| `src/lib/candidate-session.ts` | The candidate workspace: autosave, telemetry, test runs, assistant, submit, deadlines |
| `src/lib/sandbox/` | The Docker sandbox and per-language settings (ADR 005) |
| `src/sandbox-host/`, `src/lib/sandbox/remote-*.ts` | The sandbox host and the worker's signed, TLS client for it (ADR 012) |
| `src/lib/ops-alerts.ts` | Sandbox outage alerts (ADR 013) |
| `src/jobs/` | The worker: sandbox runs, scoring features once the hidden tests finish, ending timed-out sessions, retention deletion |
| `src/lib/scoring/` | The scoring rules (ADR 008): features, flags and scores. Pure functions, versioned |
| `src/lib/reports.ts` | Candidate and role reports, marking, flag review. Each is audited |
| `src/lib/outcomes.ts` | Placements, outcome emails and the email link, outcomes and "reports given" (ADR 009) |
| `src/lib/london.ts` | Dates and deadlines in London time |
| `src/lib/pooling/` | Pooled calibration records (ADR 010): the keyed agency code, bands, the daily copy, the thresholded report and its settings |
| `src/lib/erasure.ts` | Erasure requests and the hourly erasure job (ADR 010) |
| `src/lib/rate-limit.ts`, `src/lib/security/csp.ts`, `src/proxy.ts` | Rate limits, the Content Security Policy and HSTS (ADR 011) |
| `src/lib/log.ts` | JSON log lines, with emails, row details and tokens removed |
| `scripts/erasure-restore.ts` | Re-applying erasures after a backup restore (runbook) |
| `scripts/load-test.ts` | The load test on synthetic data |
| `src/app/(app)/a/[token]/use-telemetry.ts` | What the browser captures, and what it never captures |
| `src/auth.ts` | Staff sign-in (Auth.js, email magic links) |
| `src/app/(app)/(staff)/` | Staff pages |
| `src/app/(app)/a/[token]/` | Candidate pages (no sign-in; the link is the key) |
| `src/app/(app)/o/[token]/` | The outcome email's page (no sign-in; opening it records nothing) |
| `src/app/(marketing)/`, `src/marketing/` | The marketing site: pages, components, tokens and photos (ADR 006) |

Roles: **agency admin** (team and audit log, plus everything a recruiter does), **recruiter** (candidates, reports, marking and integrity flag review), **StickHire staff** (no default access to agency data; they see each agency's "reports given" counts, the pooled report above its thresholds, the pooling settings, and erasure requests as IDs and dates). Only agency admins raise erasure requests. Candidates have no account; they use a single-use link.

## Documents

- `docs/`: source documents (product architecture and data schema, compliance and data protection framework, technical innovation design).
- `docs/adr/`: architecture decision records.
  - [001](docs/adr/001-single-typescript-stack.md): one TypeScript codebase on plain PostgreSQL
  - [002](docs/adr/002-agency-isolation-with-row-level-security.md): agency isolation with row-level security
  - [003](docs/adr/003-candidate-access-by-single-use-link.md): candidate access by single-use link
  - [004](docs/adr/004-versioned-task-templates-and-assessments.md): versioned task templates and assessments
  - [005](docs/adr/005-code-sandbox.md): running candidate code in a server-side container sandbox
  - [006](docs/adr/006-marketing-site-styling.md): styling the marketing site with CSS Modules and design tokens
  - [007](docs/adr/007-marketing-site-hosting.md): marketing site hosting (deferred)
  - [008](docs/adr/008-rules-based-scoring-and-integrity-flags.md): rules-based scoring, integrity flags and reports
  - [009](docs/adr/009-outcome-loop.md): the outcome loop
  - [010](docs/adr/010-pooling-and-protection.md): pooled calibration records, erasure and retention
  - [011](docs/adr/011-deployment-and-hardening.md): deployment and hardening (deployment settings are a draft)
  - [012](docs/adr/012-remote-sandbox-runner.md): the remote sandbox runner
  - [013](docs/adr/013-sandbox-outage-alerts.md): sandbox outage alerts
- `docs/ops/` (drafts for a data protection specialist): the [runbook](docs/ops/runbook.md), the [breach procedure](docs/ops/breach-procedure.md) and the [penetration test scope pack](docs/ops/pentest-scope.md).
- [docs/pooling-terms-draft.md](docs/pooling-terms-draft.md): pooling terms for agencies (draft for a data protection specialist).
- `docs/design/`: the marketing site design pack (brand rules, page spec with final copy, tokens).
- [docs/BUILD_LOG.md](docs/BUILD_LOG.md): what each phase built, why, and what is not done.

## Stack

Next.js and TypeScript, PostgreSQL 16 with Drizzle, Auth.js, pg-boss for scheduled jobs, Vitest and Playwright, GitHub Actions, Docker. Hosting on AWS London (eu-west-2), with all data kept there; the settings are in ADR 011, and no cloud resources exist yet. See ADR 001 for the reasons behind the stack.
