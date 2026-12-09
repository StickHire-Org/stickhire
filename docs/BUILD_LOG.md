# Build log

One entry per phase: date, what was built, why, and what is not done.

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

**Open questions before or during Phase 1**
- How candidates access an assessment: a one-time link with no account, or a sign-in. This affects whether candidate email addresses are stored at all, since the documents say the agency holds the link between the pseudonymous `candidate_ref` and the person.
- Who the "reviewer" role is: agency staff who review integrity flags, or StickHire staff.
