# StickHire

Telemetry and AI-fraud assessment for boutique UK tech recruitment agencies. Candidates complete a sandboxed technical task. StickHire produces a transparent work score, a separate AI-collaboration score, and integrity flags for human review. After a hire, it records whether the person survives the agency's rebate window, and uses those outcomes to calibrate scoring over time.

## Status

Repository setup only. No application code yet. Phase 1 (foundation) is next.

## Documents

- `docs/`: source documents (product architecture and data schema, compliance and data protection framework, technical innovation design).
- `docs/adr/`: architecture decision records. Start with [ADR 001](docs/adr/001-single-typescript-stack.md), which sets the stack.
- [docs/BUILD_LOG.md](docs/BUILD_LOG.md): what each phase built, why, and what is not done.

## Stack

Next.js and TypeScript, PostgreSQL 16 with Drizzle, Auth.js, pg-boss, Vitest and Playwright, GitHub Actions, Docker. Hosting on AWS London (eu-west-2). See ADR 001 for the reasons.

## Ground rules

- The agency is the data controller; StickHire is the processor.
- No solely automated hiring decisions. Integrity flags go to a human reviewer and never lower a score automatically.
- Synthetic data only until a DPIA is complete. All seed data is labelled as synthetic.
- No secrets in the repository.
