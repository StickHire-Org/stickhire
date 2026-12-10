# ADR 008: Rules-based scoring, integrity flags and reports

- Status: Accepted
- Date: 2026-12-10
- Decided by: Maritha Miracle, CTO

## Context

Phase 4 turns a finished session into something a recruiter can read. The source documents call for:

- a transparent work score
- a separate AI-collaboration score
- integrity flags for human review

Several hard rules apply:

- No solely automated decisions. A flag goes to a person and never lowers a score.
- Keystroke timing is never used to identify a person.
- Scoring is rules-based. Calibration comes only behind a feature flag, and nothing may be described as machine learning.
- Who saw what is audited.

The decisions below were agreed before the build. They are recorded here with the reasons.

## Decision

### 1. Each rubric criterion has one marker

Each criterion is marked either by the hidden tests or by a recruiter, never both. The template author chooses per criterion (`RubricCriterion.scoredBy`).

| Marker | How the criterion is scored |
|---|---|
| Hidden tests | The share of hidden tests that passed |
| Recruiter | A mark from 0 to 4, divided by 4 |

- **Older criteria.** Criteria saved before Phase 4 have no `scoredBy` value and are marked by a recruiter. Old template versions are never changed (ADR 004).
- **Validation.** A template is refused if a criterion is marked by the hidden tests but the template has none.
- **When the hidden tests can't decide.** If the hidden tests error, time out, produce no result, or the task has none, the criterion passes to a recruiter. A machine problem is never scored as 0.
- **The total.** The work score is the weighted sum out of 100. It is shown only when every criterion has a mark.
- **Incomplete scores.** Until then the report says "Incomplete" and shows the points from the criteria marked so far and what those criteria are worth. It shows no total.

### 2. Scores are worked out in three steps, all in `src/lib/scoring/`

These are pure functions, unit-tested in `tests/unit/scoring.test.ts`.

1. **Features** (`features.ts`) are the measurements:
   - Paste ratio in the code editor: pasted characters ÷ (pasted + typed).
   - Typing rhythm: the smallest standard deviation of the gaps between keys, over any 100 consecutive key gaps.
   - Time away from the page.
   - Assistant counts.
   - The hidden-test result.
2. **Flags** (`flags.ts`) are fixed thresholds applied to the features.
3. **Scores** (`scores.ts`) are worked out from the features, the rubric and the latest marks.

The worker works out features and flags once the hidden tests finish. If the task has no hidden tests, they are worked out when the session ends.

They are stored in `session_features` and `integrity_flags`, tagged with a rules version (`rules-1`). Storing them matters because:

- Raw telemetry is deleted after 90 days, so it can't be recomputed later.
- A report someone has read can't change underneath them.

The scores themselves are recomputed each time a report opens, so they always reflect the latest marks. Any change to a rule needs a new rules version.

### 3. The AI-collaboration score averages the parts that apply

| Part | Counts toward the score? | How it is measured |
|---|---|---|
| Tested after inserting assistant code | Yes | Share of inserts followed by a test run |
| Reworked inserted code | Yes | Share of inserted suggestions (20 characters or more) that don't appear unchanged in the final solution |
| Prompt specificity | No, information only | Prompts that name a function, class or variable defined in the code |
| Handling of flawed suggestions | No | Shown as "not measured" |

- **How inserts are matched.** Only the length of an insert is recorded (no content in telemetry). So a suggestion counts as inserted when an insert of exactly its length happened.
- **When there is no score.** The result is "not applicable", with the reason, when:
  - the assistant wasn't available, or
  - the candidate didn't use it, or
  - nothing was inserted.

### 4. Flags ask a person to look, and change nothing

There are two rules, applied only when timing signals were on.

| Rule | Raised when |
|---|---|
| `paste_ratio` | More than 40% of the characters added in the code editor were pasted, and at least 200 characters were pasted (so small pastes aren't flagged) |
| `typing_rhythm` | In some run of 100 key gaps, the gaps varied by less than 2 ms (standard deviation) |

**Threshold sources.** The two main thresholds (40% and 2 ms) were agreed before the build. The 200-character minimum was added here to keep small pastes from raising flags. None of these numbers has been validated.

**Wording.** Every flag:

- starts "Worth a look"
- lists possible innocent causes, always including voice dictation, assistive technology and pasting from the candidate's own notes
- says it changes no score and is not a finding about the candidate

A unit test scans the flag text and the report pages for words that imply cheating. The e2e test checks the rendered report.

**Not used for identity.** Typing rhythm is compared only with a fixed threshold. It is never compared between sessions or used to identify anyone.

**Timing signals off.** Nothing timing-based is measured and the report says "Assessed on work alone".

**Time away from the page** is shown as information only. It is never a flag and never part of any score.

### 5. People's decisions are append-only

Recruiter marks are stored in `rubric_marks` and flag decisions in `flag_reviews`. Changing a mark or a decision adds a new row, and the latest row counts. Both histories are shown on the report.

- The app role cannot update or delete either table.
- There is no blocking trigger (unlike `audit_log`). This lets erasure in Phase 6 remove a session's rows by cascade.
- The app role also cannot edit features or flags.

The flag decisions are "No concern" and "Follow up with the candidate". Neither changes a score.

### 6. Reports are for agency staff only

| Page | What it shows |
|---|---|
| `/candidates/[sessionId]` | One printable candidate report |
| `/roles/[id]/report` | Every finished session for a role, in the order the candidates finished. It is not a ranking. |
| `/review` | The flag queue, with undecided flags first |

- **Banner.** Every report starts with "Prototype rules, not validated. A person makes the decision."
- **Candidates** see no scores or flags in the app.
- **Audit.** Opening a report, marking and reviewing are each recorded in the audit log.
- **Permissions.**
  - `reports.view` and `work.mark`: agency admin and recruiter.
  - `flags.review`: unchanged.
  - StickHire staff have none of these permissions.

### 7. Candidate notes follow the work-product retention rule

The workspace has a Notes box. Its text is stored as a third work file (`work_files.file = 'notes'`).

**Retention.** Notes are assessed work, read for criteria such as "Explanation". So they follow the work-product (submission) rule: the agency's `work_retention_days` setting, default 90 days, enforced by `purge_expired_data()`. They do not follow the fixed 90-day raw-telemetry rule. Keystrokes typed in the Notes box are still raw telemetry, deleted after 90 days.

**Personal details.** The box tells candidates not to include personal details such as their name, email address or phone number.

## Retention summary

| Data | Kept for |
|---|---|
| Raw telemetry | 90 days after the session ends |
| Solution, tests, notes, assistant conversation, runs | The agency's work retention setting (default 90 days) |
| Session features, flags, marks, flag decisions | The life of the agency record. This is the compliance framework's "session features and scores" row. |

## Consequences

- **Explainable.** Each number on a report can be traced to a rule, its inputs and a rules version.
- **Some reports stay incomplete.** Until a recruiter marks, there is no total.
- **No calibration yet.** The thresholds are guesses until outcomes data exists (Phase 5). Calibration, if added, goes behind a feature flag with a new rules version.
- **A rare gap.** If the worker crashes during the hidden-test run, the stuck run is later marked as an error but no features are stored. The report then says "Not worked out yet". This needs a retry job (Phase 7).
