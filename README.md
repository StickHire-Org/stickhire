# StickHire

Telemetry and AI-fraud assessment for boutique UK tech recruitment agencies. Candidates complete a sandboxed technical task. StickHire produces a transparent work score, a separate AI-collaboration score, and integrity flags for human review. After a hire, it records whether the person survives the agency's rebate window, and uses those outcomes to calibrate scoring over time.

## Status

Repository setup only. No application code yet.

Phase 1 (foundation) starts once:

- the source documents are in `docs/` (product architecture and data schema, compliance and data protection framework, technical innovation design), and
- the technology stack has been approved.

## Ground rules

- The agency is the data controller; StickHire is the processor.
- No solely automated hiring decisions. Integrity flags go to a human reviewer and never lower a score automatically.
- Synthetic data only until a DPIA is complete. All seed data is labelled as synthetic.
- No secrets in the repository.
