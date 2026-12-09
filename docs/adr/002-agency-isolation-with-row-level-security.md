# ADR 002: Agency isolation enforced by the database with row-level security

- Status: Accepted
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO

## Context

Each recruitment agency is the data controller for its own assessments, and StickHire is the processor. One agency must never see another agency's candidates, telemetry, outcomes or audit log. The usual way to do this is to add `WHERE agency_id = ?` to every query. That works until one query forgets it, and that one mistake is a data breach.

## Decision

Enforce isolation in PostgreSQL with row-level security (RLS), and keep the `WHERE agency_id` filters in application code as a second layer.

- Every table holding agency data has a non-null `agency_id` and an RLS policy: a row is visible, and can be written, only when its `agency_id` equals the transaction's `app.agency_id` setting.
- The app sets that setting at the start of each transaction through one function, `withAgency()` in `src/db/agency-scope.ts`. The setting ends with the transaction, so a pooled connection cannot carry one agency's context into the next request.
- The app connects as `stickhire_app`, a role that does not own the tables and is not a superuser, so the policies always apply to it. Migrations run as the owner.
- Child tables reference `(session_id, agency_id)` together, so a telemetry row or outcome can never point at another agency's session.
- The audit log is append-only. The app role has no UPDATE or DELETE rights on it, and a trigger blocks changes by any role.

## Exceptions

- **`users` and the Auth.js tables have no RLS**, because sign-in has to find a user by email before any agency is known. Code that reads users (`src/lib/team.ts`) filters by the actor's agency, and tests check that one agency cannot list or change another's users.
- **Candidate link lookup.** A candidate has no account, so the agency is unknown until the link is found. One `SECURITY DEFINER` function, `find_assessment_link(token_hash)`, returns the link id and agency id, and only to a caller holding the token. Everything after that runs under RLS.

## Options rejected

1. **Application filters only.** Simpler, but one missed filter exposes another agency's data, and nothing catches it.
2. **A separate database or schema per agency.** Strong isolation, but migrations, backups and pooled calibration get much harder, for no gain at pilot scale.

## Consequences

- Tests in `tests/integration/agency-isolation.test.ts` run as the app role and prove that a query with no `WHERE` clause still returns only the current agency's rows.
- Background jobs that work across agencies (retention deletes, calibration) will need their own role with explicitly granted rights. Each will be recorded when it is built.
