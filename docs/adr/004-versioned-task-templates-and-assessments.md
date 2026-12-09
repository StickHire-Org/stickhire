# ADR 004: Task templates are versioned, and an assessment pins one version

- Status: Accepted
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO

## Context

The data schema describes `assessment_id` as the "role simulation version". The technical innovation design gives each task a rubric whose weights are set by an expert panel and later tuned with outcome data. Two things follow:

- Candidates compared with each other must have taken the same task and been scored against the same rubric. If a recruiter edits the instructions or weights halfway through a hiring round, earlier and later candidates are no longer comparable.
- Calibration (Phase 6) links scores to outcomes. It needs to know exactly which task and rubric produced each score.

## Decision

- A **task template** is a name. Its content (instructions, time limit, whether the AI assistant is on, and the rubric) lives in **template versions**.
- **Versions never change.** Editing a template writes version n+1. The app's database role has no UPDATE or DELETE rights on `task_template_versions`, so this holds even if application code gets it wrong.
- An **assessment** pairs one job role with one template version. The database allows only its `closed_at` column to change, so its role and version are fixed. Sessions and candidate links reference the assessment.
- To move a role to a newer task, the recruiter adds a new assessment. Candidates already invited stay on the version they were given.
- **Rubrics are transparent by construction:** up to 10 named criteria, each with a short description and a whole-number weight, with weights adding up to 100. Each weight therefore reads as a percentage of the work score.

## Options rejected

1. **Editable templates, with assessments pointing at the template.** Simpler, but an edit silently changes the task for candidates mid-round and breaks comparison and calibration.
2. **Copying the template's content into each assessment.** Also keeps assessments stable, but duplicates content and makes "which candidates took the same task?" harder to answer.

## Consequences

- Scoring (Phase 4) and calibration (Phase 6) can group results by template version with confidence.
- Task language, starter code and tests are not part of a version yet. They will be added as new columns with the sandbox design in Phase 3, which means a migration on this table.
