# ADR 001: One TypeScript codebase on plain PostgreSQL for the prototype and pilots

- Status: Accepted
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO
- Supersedes: the technology choices in *Product Architecture and Data Schema* (draft), which will be updated to match this record

## Context

*Product Architecture and Data Schema* proposes four moving parts:

- a Node.js and TypeScript ingestion service for telemetry,
- a Python and FastAPI service for orchestration, scoring, outcomes and ATS webhooks,
- PostgreSQL with the TimescaleDB extension, with telemetry stored as a hypertable,
- Redis for short-lived buffering.

That design aims at production scale. The next stage is a prototype and a small number of agency pilots, built and run by one developer. At that stage, the main risks are:

- **Security and compliance mistakes.** We handle candidate personal data as a processor. Every extra service adds another authentication boundary, another set of secrets, another dependency tree to patch, and another place where access control or audit logging can be forgotten.
- **Delivery speed.** Two languages mean two toolchains, two test setups and two deployment pipelines for one person to maintain.
- **Explainability.** The CTO has to be able to explain every part of the system to agencies, a data protection specialist and investors.

Expected pilot load is small. A 30-minute session sending a telemetry batch every few seconds produces hundreds of rows per session, not millions. A handful of agencies running tens of sessions a week is well within what a single PostgreSQL instance handles without special extensions.

## Decision

Build the prototype and pilots as **one TypeScript application** on **plain PostgreSQL**:

| Concern | Choice | Why |
|---|---|---|
| Web app and API | Next.js (App Router) with TypeScript, Node 22 LTS, pnpm | One language and one deployment for the candidate workspace, recruiter pages and API routes. |
| Database | PostgreSQL 16 | Enough for pilot telemetry volumes. Row-level filtering by agency is easy to enforce and test in one place. |
| Database access and migrations | Drizzle ORM, with migrations kept as plain SQL files | The schema reads as SQL, so it can be reviewed against the data schema document line by line. No hidden query engine. |
| Authentication | Auth.js with email magic links for agency staff | No passwords to store or leak. The candidate access model is decided separately (see open questions in BUILD_LOG). |
| Background jobs | pg-boss | Runs on the same PostgreSQL, so retention deletes, outcome reminders and scoring jobs need no extra infrastructure. Jobs are transactional with the data they change. |
| Tests | Vitest (unit and integration), Playwright (end to end) | Standard TypeScript tools; integration tests run against a real PostgreSQL in Docker. |
| CI | GitHub Actions | Lint, type check, migrations and tests on every push. |
| Local and sandbox runtime | Docker and Docker Compose | Same database version locally and in CI. The candidate code runner (Phase 3) is a separate locked-down container. |
| Hosting | AWS London (eu-west-2) | As set out in the architecture and compliance documents. Unchanged. |

Telemetry is stored in an ordinary `telemetry_events` table with the columns from the data schema, indexed on `(session_id, event_time)`. The 90-day deletion of raw telemetry is a scheduled pg-boss job.

## Options rejected, and why

1. **Separate Node.js ingestion and Python FastAPI services (as in the architecture document).** Rejected for now. Two services double the security surface, the deployment work and the testing effort, for no benefit at pilot load. Scoring at this stage is a set of transparent rules, which TypeScript handles as well as Python.
2. **TimescaleDB.** Deferred. Hypertables and compression help with very large time series. Pilot volumes do not need them, and leaving them out keeps the database a standard managed PostgreSQL. Because the table design stays the same, switching later is a migration, not a rewrite.
3. **Redis for buffering.** Deferred. The browser already batches events every few seconds, and PostgreSQL can absorb those writes directly. Redis would be one more stateful service to secure and one more place where candidate data could linger outside the retention rules.
4. **Prisma instead of Drizzle.** Rejected. Prisma's own schema language and generated query engine sit between the code and the SQL. Drizzle keeps the schema close to plain SQL, which is easier to audit and explain.
5. **A Redis-backed job queue such as BullMQ.** Rejected because it depends on Redis (see 3). pg-boss gives the same retries and scheduling on the existing database.

## Consequences

- One repository, one language, one deployment. Access control, agency scoping and audit logging live in one codebase and are tested together.
- Statistical calibration (Kaplan-Meier, Cox regression, Bayesian partial pooling) has better libraries in Python than in TypeScript. When outcome data is large enough to justify those models, and only behind a feature flag, a **separate Python job** will be added for calibration. It will read the de-identified calibration records and write results back. That will be recorded in its own ADR.
- This decision is revisited if any of the following happens: telemetry writes or query times measured in the prototype stop meeting their targets; the number of concurrent sessions grows beyond pilot scale; or calibration needs the Python statistics libraries.
- *Product Architecture and Data Schema* will be updated to match this record.
