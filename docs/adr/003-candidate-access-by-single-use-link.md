# ADR 003: Candidates reach an assessment by a single-use link, with no account

- Status: Accepted
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO

## Context

The compliance framework makes the agency the controller and asks StickHire to hold as little candidate data as possible. The agency already holds the link between a pseudonymous `candidate_ref` and the real person. A candidate account, with an email address and a login, would make StickHire hold that link too.

## Decision

- The agency sends the candidate a link. **StickHire never stores the candidate's email address.**
- The link carries a random 256-bit token. Only its SHA-256 hash is stored, with an expiry, the agency, the assessment and the `candidate_ref`. A fast hash is enough because the token is random, not a password a person chose.
- **Single-use means it can start only once.** Starting creates the assessment session and returns a second secret, the resume secret, which the candidate's browser keeps (stored hashed too). A refresh or a dropped connection in the same browser resumes the same session. Anyone else holding the link cannot start a second session.
- Expiry stops new starts. It does not cut off a session in progress.
- The agency can revoke a link and issue a new one, for example for a candidate who must move to another device, or as a reasonable adjustment.
- Requests to see, correct or delete a candidate's data go through the agency as controller.
- Opening, resuming and revoking a link are all written to the agency's audit log.

## Options rejected

1. **Candidate sign-in by magic link.** It would mean storing candidate email addresses, which goes against data minimisation.
2. **A link that works any number of times until it expires.** A forwarded or leaked link could be used by someone else during the session.
3. **A link that works exactly once and then never again.** A refresh would lock the candidate out mid-test.

## Decided later

- How long a started session may be resumed: until its deadline (start time plus the task's time limit) plus 30 seconds' grace. Decided in ADR 005 (Phase 3).
