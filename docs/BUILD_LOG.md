# Build log

One entry per phase: date, what was built, why, and what is not done.

## 2026-12-09: Phase 1, foundation

**Built**
- Next.js and TypeScript app, Docker Compose for Postgres 16 and Mailpit, and GitHub Actions CI. CI runs lint, the type check, a check that migrations match the schema, unit and integration tests, the build and browser tests.
- Schema and migrations (`src/db/schema.ts`, `drizzle/`):
  - From the data schema document: `assessment_sessions`, `telemetry_events` and `placement_outcomes`, with the document's columns and value lists as CHECK constraints.
  - For Phase 1: `agencies`, `users` (with role and agency), the Auth.js tables, `assessment_links` and `audit_log`.
- Agency isolation in the database with row-level security ([ADR 002](adr/002-agency-isolation-with-row-level-security.md)). The app connects as a restricted role, so the policies always apply to it.
- Staff sign-in by email magic link (Auth.js), with sessions stored in the database. Only users added by an agency admin can sign in, and the sign-in form does not reveal whether an address has an account.
- Roles, all checked on the server: `agency_admin`, `recruiter`, `stickhire_staff`. The brief's "reviewer" is the recruiter, as agreed: flag decisions will be recorded under the recruiter's user ID. StickHire staff have no default access to agency data.
- Candidate access by single-use link ([ADR 003](adr/003-candidate-access-by-single-use-link.md)): link creation, start once, resume with a secret, expiry and revocation. This is library code with tests. The screens come in Phase 2.
- An append-only audit log covering sign-in, team views and changes, audit log views, and candidate link events.
- Team page (add members, change roles, deactivate), audit log page and dashboard.
- Scripts to create an agency, and to seed synthetic data (two fictional agencies, every name marked "Synthetic", `.example` email addresses).

**Tests**
- 58 unit and integration tests, all passing. They run as the app's own database role and cover row-level security, the append-only audit log, schema rules, team management across agencies, and candidate link behaviour, including two opens of the same link at the same moment.
- 5 browser tests, all passing: the magic-link sign-in, the admin flow, the recruiter and StickHire staff being refused, and no email being sent to an unknown address.

**Differences from the documents**
- `telemetry_events` has an `agency_id` column, which the document does not list. Row-level security needs it on every agency table.
- Telemetry event types are `KEY`, `PASTE` and `FOCUS` from the document, plus `RUN`, `TEST_RESULT` and `ASSISTANT` as agreed. There is no `EDIT` type. Columns for the metadata of the new types are added in Phase 3.
- `session_features` (Phase 4) and `calibration_records` (Phase 6) are not created yet. The document describes their contents but not their columns, and creating them now would mean inventing columns.
- `assessment_sessions.assessment_id` has no foreign key yet, because the assessments table comes in Phase 2.

**Not done**
- No candidate-facing screens, invites or consent notices yet (Phase 2).
- No deployment yet. Hosting on AWS London is planned (Phase 7).
- *Product Architecture and Data Schema* still describes the original stack (see ADR 001).

**Open questions**
- `FOCUS` events: the capture code in the document records a visibility state and a task ID, but the schema has no columns for them. To settle in Phase 3.
- How long a started session may be resumed (ADR 003). Phase 3.
- How long the audit log itself is kept. It holds IDs only, never candidate content. To decide with the retention work in Phase 6.
- Auth.js v5 is still labelled beta (5.0.0-beta.32), though it is the version Auth.js recommends for Next.js App Router. The version is pinned exactly. Review it when v5 is released as stable.

## 2026-12-09: Phase 0, setup

**Built**
- Private repository `StickHire-Org/stickhire`, with a README and a `.gitignore` that keeps secrets and local data out of the repo.
- Source documents added to `docs/`: *Product Architecture and Data Schema*, *Compliance and Data Protection Framework*, *Technical Innovation Design* (all drafts).
- [ADR 001](adr/001-single-typescript-stack.md): one TypeScript codebase on plain PostgreSQL for the prototype and pilots.

**Why**
- The stack in the architecture document (Node ingestion, Python FastAPI, TimescaleDB, Redis) is aimed at production scale. ADR 001 records the simpler choice for one developer at pilot scale, and when to revisit it.

**Not done**
- No application code. Phase 1 (foundation) is next.
- *Product Architecture and Data Schema* still describes the original stack. It is to be updated to match ADR 001.

**Open questions before or during Phase 1** (both answered; see the Phase 1 entry)
- How candidates access an assessment. Answer: a single-use link, with no account (ADR 003).
- Who the "reviewer" role is. Answer: agency staff only. The recruiter reviews flags.
