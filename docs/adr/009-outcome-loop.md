# ADR 009: The outcome loop

- Status: Accepted
- Date: 2026-12-10
- Decided by: Maritha Miracle, CTO

## Context

The source documents describe the outcome loop like this:

- **What they ask for.** At the end of the agency's rebate window, and optionally at day 30, the agency gets a one-click email prompt. The answer is stayed, left or rebate, plus a reason category.
- **Response rates.** StickHire tracks response rates per agency, because agencies may skip reporting failures.
- **The limit.** Only hired people ever get an outcome, and reports must say so.
- **The schema.** It has `placement_outcomes`, with nothing to say when a placement started or how long its window is.

Calibration, which links scores to outcomes and pools them, belongs to Phase 6 (ADR 004). This phase only collects the outcomes.

## Decision

### Placements

A recruiter records a placement from the candidate's report by giving a start date. Placements live in a new `placements` table, one per finished assessment.

- **Copied settings.** The agency's rebate window (default 90 days) and its day-30 choice are copied onto the placement when it is recorded. A later change to the settings never alters an existing placement.
- **Window end.** It is stored. A check constraint keeps it equal to start + window.
- **No edits.** Placements can't be edited by the app.
- **Assessment required.** For now every placement links to a finished assessment. `placement_outcomes.session_id` stays nullable for a future ATS integration.

### London dates

All dates and deadlines use Europe/London (`src/lib/london.ts`):

- Start dates and due dates are calendar dates (Postgres `date`), so the time of day and BST don't matter.
- The day-30 checkpoint is start + 30 days. The window-end checkpoint is start + window.
- The worker sends emails at 08:00 London time.
- Every staff-facing date and time is shown in London time, including the pages built before this phase.

### Emails, and the link that can't be triggered by a scanner

The worker emails each checkpoint once from its due date. If there's no answer after 7 days, it sends one reminder.

- **Who gets it.** The email goes to the recruiter who recorded the placement. If they've been deactivated, it goes to the longest-standing agency admin.
- **Content.** The email holds the role, the pseudonymous candidate reference and the start date. It never includes names (StickHire holds none).
- **When asking stops.** Nothing more is asked once any checkpoint's latest answer is "left" or "rebate". Day 30 isn't asked once the window-end checkpoint has an answer.

**The link.** It holds a random token, stored only as a SHA-256 hash. It works for one answer, for 30 days.

- **Opening it is a GET and records nothing.** Mail scanners open links on their own, so a true one-click link would record answers nobody chose.
- **The page.** It shows the three answers with their definitions, the reason list and three buttons.
- **Recording.** Only a button press (a POST) records the answer.
- **Tests.** One integration test and one end-to-end test open the link several times and check that nothing was recorded.

**Correcting a start date.** A placement row is never edited. A correction is a new row in `placement_corrections`, and the latest correction is the start date in use. The SQL view `placement_dates` and `withCurrentDates()` in TypeScript apply the same rule.

- **The window moves with the start date.** The window length stays as recorded.
- **Re-asking.** Sent emails are matched to their checkpoint's date, so a checkpoint whose date moves is asked about again on its new date.
- **History.** The original start date and every correction are shown.
- **Audit.** Each correction gets an audit entry. It holds no dates, because the audit log outlives the placement.

**What the link records.** The answer is recorded as the email's recipient, with `source = 'email_link'`. Its audit entry says "via email link". Once a checkpoint has an answer, the link refuses another, so corrections need sign-in.

### Outcomes

Outcomes are append-only.

- **Corrections.** Signed-in staff can record or correct an outcome. A correction adds a row, and the latest row counts. The page shows the history, with who recorded each answer and how.
- **Reasons.** They come from the fixed list in the data schema (skills, fit, left for another offer, client change, other), with no free text. A reason is required for "left" and "rebate" and refused for "stayed". The database enforces this too.
- **"Stayed" timing.** "Stayed" can only be recorded from the checkpoint's date. "Left" and "rebate" can be recorded at any point after the start date.
- **Definitions.** These are shown wherever an outcome is recorded:
  - Stayed: still in the role on this date.
  - Left: has left the role, and no rebate or refund was given.
  - Rebate: left within the window and the agency gave the client a rebate or refund.
- **Scores.** Outcomes never change any score.

### Reports given

"Reports given" counts how many of the checkpoints an agency was emailed about have an answer.

- **Who sees it.**
  - The agency sees its own count on the Outcomes page.
  - StickHire staff see every agency's count on a page of their own. It comes from a database function that returns counts only, with no candidate or placement data.
  - This is the one thing StickHire staff can see without access to an agency.
- **Audit.** Viewing either page is audited.

### Only hired people get an outcome

The report banner on every report says so, and so does the Outcomes page.

## Alternatives considered

- **A true one-click GET link.** Rejected: mail scanners would record answers nobody chose.
- **A link that needs sign-in first.** Rejected for now: it adds steps, so fewer agencies would answer. Corrections still need sign-in.
- **Reading the window from the agency's current settings.** Rejected: changing the setting would silently move the deadlines of placements already recorded.

### Retention: 12 months after the window ends

The daily retention job (`purge_expired_data()`) deletes a placement, its outcomes, its sent emails and its corrections 12 months after its window ends (the corrected window, in London time).

- **Kept.** The session and its scores stay.
- **Audit entries.** They record that an outcome was recorded, how, and for which checkpoint, but never the result or reason. So no copy of an outcome outlives the deletion.

### Candidate notice (draft-2)

The notice now says:

- The agency records the start date, whether the person stayed, and a reason from a short list.
- These records are kept for 12 months after the window ends.
- StickHire uses them "in a form that does not show your name".
- The agency decides who to hire, not StickHire.

**Why "in a form that does not show your name".** The records are **pseudonymous, not anonymous**. They carry the candidate reference and the agency's ID, so the agency can link them back to the person. That is why the notice doesn't say "with names and agency details removed", which the old wording did.

**Still a draft.** The notice is still a draft for review by a data protection specialist.

**Sessions already started.** They keep the version they were shown (`2026-12-09-draft-1`), which is recorded on each session.

## Consequences

- **What the data can and can't show.** Outcomes are attached to exact placements and checkpoints, with a record of who reported them and how. The response rate can be watched before any data is used in Phase 6.
- **Start dates.** A wrong start date can be corrected. Nothing is lost.

## Retention of everything linked to a candidate

| Record | Holds | Kept for (now) | Source |
|---|---|---|---|
| `assessment_links` | Candidate reference, token hash, dates, timing choice | **No limit** | None |
| `assessment_sessions` | Candidate reference, dates, notice version, timing choice | **No limit** | None |
| `telemetry_events` | Timing and counts | 90 days after the session ends | Framework |
| `work_files` (solution, tests, notes), `assistant_messages`, `code_runs` | Work product | Agency setting, default 90 days | Framework |
| `session_features`, `integrity_flags`, `rubric_marks`, `flag_reviews` | Scores, flags, marks, decisions (a reviewer's note is free text, up to 500 characters) | Life of the agency record | Framework says "agency setting, deleted with the agency record" |
| Reports | Not stored: worked out each time they are opened | n/a | n/a |
| `placements`, `placement_corrections`, `placement_outcomes`, `outcome_prompts` | Start date, outcomes, reasons, emails sent | 12 months after the window ends | This ADR |
| Outcome emails in the recruiter's mailbox | Role, candidate reference, start date | The agency's own mail retention | Outside StickHire |
| `audit_log` | IDs, who did what, and short metadata (rubric mark values, flag decisions) | **No limit**, and append-only | Open since Phase 1 |

### Where these don't fit together (to decide before any pilot)

> **Update (Phase 6):** [ADR 010](010-pooling-and-protection.md) resolves 1, 2, 4 and 5:
> - an agency setting for assessments and scores (default 24 months, minimum 12)
> - deletion of sessions and links
> - a 24-month audit log
> - an erasure process
>
> On 3: flag notes are still free text, but they are now deleted with the session. The table above describes Phase 5.

1. **Scores have no agency setting.** The framework says session features and scores follow an agency setting. They are currently kept for the life of the agency record, with no setting. The notice says the same, so it is consistent, but it doesn't match the framework.
2. **Sessions and links are never deleted.** A candidate reference lives forever, even after everything about the candidate has gone.
3. **Reviewers' notes on flags are free text,** kept for the life of the agency record.
4. **The audit log is kept forever.** It is append-only, enforced by a trigger, and refers to the agency. As a result:
   - it can never be deleted
   - the agency record can't be deleted either, so "deleted with the agency record" can't happen today
   - it also holds rubric mark values and flag decisions
5. **There is no erasure process yet** (Phase 6).

**Proposal.** A single agency setting, "keep assessments and scores for N months after the assessment ends", default 24 months. It would delete:

- the session and its link
- its scores, flags, marks and reviews
- any placement left

Unstarted links would go 90 days after they expire. For the audit log, choose a retention period (proposed: 24 months), delete it only through the retention function, and stop copying mark values into it. Phase 6 must create the de-identified calibration record before a placement's 12 months run out.
