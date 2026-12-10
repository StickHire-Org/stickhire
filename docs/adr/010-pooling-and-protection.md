# ADR 010: Pooled calibration records, erasure and retention

- Status: Accepted
- Date: 2026-12-10
- Decided by: Maritha Miracle, CTO

## Context

Phase 5 records what happens after a hire. Calibration means comparing scores with outcomes across agencies. That needs a pooled set of records that outlives each agency's own 12-month placement records, without letting anyone work out who a record is about.

ADR 009 also left five problems open before any pilot:

1. Scores had no agency retention setting.
2. Sessions and links were never deleted.
3. Flag notes are free text.
4. The audit log was kept forever.
5. There was no erasure process.

## Decision

### Pooled records are pseudonymous, not anonymous

A pooled record (`calibration_records`) holds only:

- the work score band
- the AI-collaboration score band
- the outcome
- the reason category
- the rules version
- a keyed code for the agency

It has no session, candidate reference, agency ID, template or date field. Its ID is random and it has no timestamp.

**It is still pseudonymous, not anonymous.** While the source records exist, someone with full database access could recompute a session's bands and match it. The agency code is a keyed hash, not a removal. So data protection law still applies. No notice or page calls these records anonymous, and a unit test checks every page and component for the word.

### The keyed agency code

`agencyCode = HMAC-SHA256(POOLING_KEY, agency_id)`, computed in the app (`src/lib/pooling/key.ts`). Without the key, a code can't be turned back into an agency or worked out from one.

**Where the key lives:**
- **Outside the database.** The database never sees it. The report function receives the codes of eligible agencies from the app.
- **Outside the repo.** It's an environment variable, kept in a secrets manager in production. `.env` stays local and is never committed.
- **Never logged.** Errors about the key name the variable but never include its value.

A test runs a copy and a report with a real key. It then searches every table in the `public`, `pgboss` and `drizzle` schemas, and everything written to the console, for the key in base64, base64url and hex. It finds nothing.

**Backup.** Maritha Miracle (CTO) holds the only backup copy of the key. The plan is a password manager vault that is separate from the hosting account. The exact location must be recorded in the operations runbook before pooling is switched on in production. No production key exists yet.

**If the key is lost**, existing records can no longer be linked to current agencies' "reports given". The pool would have to start again under a new key. **If the key leaks**, rotate it and treat existing codes as linkable to agencies.

### When a placement is copied

A placement is copied 30 days (`copy_after_days`) after its **final outcome** is first recorded.

**The final outcome** is the first checkpoint at which the person had left. If they never left, it is the window-end answer. The latest answer for that checkpoint counts, so a correction made within the 30 days is what gets copied.

**The copy runs daily at 04:00 London time.** The copy job is in `src/lib/pooling/copy.ts`, and the database functions are in `drizzle/0013`. It runs in one transaction across agencies:

1. `claim_calibration_copies()` picks the due placements and locks them, leaving out any candidate with a pending erasure request.
2. Each agency's scores are read under that agency's row-level security and reduced to bands.
3. All records are shuffled (with `crypto.randomInt`) and inserted together, so the insertion order reveals nothing.
4. `mark_placements_copied()` sets `placements.copied`, a boolean with no date. It first checks again for erasure requests. If one arrived, the whole batch is rolled back and the next run tries again without that placement.

**Erasure before copy wins.** An erasure request locks the candidate's placements while it is being added (a trigger). Whichever starts first, the request or the copy, finishes first. A request made before the copy stops the copy. A copy made before the request can't be found afterwards, so it stays. The notice says so.

The audit log records one system entry per run, with a count only.

### Access: StickHire staff only, for now

The app role can **insert** into `calibration_records`. It can't select, update or delete, and a test proves this.

The only way to read the pool is `pooled_report(codes)`, a SECURITY DEFINER function that returns counts per band. StickHire staff see it on **Pooled report** (`/pooling`), and every view is audited. Agencies will get access only after a data protection review.

### Thresholds, all in one place

`pooling_settings` holds every threshold. It is append-only: a change adds a row with who changed it, why and when. The latest row applies, and each change is also audited.

| Setting | Value | Effect |
|---|---|---|
| `min_agencies` | 5 | Fewer agencies in the pool: the report shows nothing at all |
| `min_placements` | 30 | Fewer placements in the pool: the report shows nothing at all |
| `min_per_band` | 5 | Fewer in a band: "too few to say", with no numbers |
| `min_reports_given_percent` | 70 | Agencies below this "reports given" are left out of the pool |
| `max_agency_share_percent` | 40 | One agency holds more than this share of a band: "too few to say" |
| `copy_after_days` | 30 | Days from the final outcome to the copy |

The database checks are **floors**. Staff can make a threshold stricter in the app. Loosening one below the approved value needs a reviewed migration.

A band below a threshold never shows a rate, only "too few to say". The function returns nulls, not numbers, for such bands.

The report shows **bands only, never quarters or dates**. For each band it shows the number of placements, the stay rate with a 95% Wilson interval, and how many left for another offer. It repeats that only hired people get an outcome.

### Bands

Work and AI-collaboration scores are each reduced to four bands of 25 points: 0–24, 25–49, 50–74 and 75–100. A work score that isn't fully marked is "incomplete". An AI score that doesn't apply is "not applicable".

### Feature flag

Pooling is off unless `POOLING_ENABLED=true`. When it is off:
- nothing is copied
- the report page says so
- the retention job doesn't wait for copies

With pooling on, the worker refuses to start without a valid key. The end-to-end tests switch it on with a throwaway key generated for the run.

### Erasure

**The agency is the controller.** The candidate asks the agency, and an agency admin raises the request on **Erasure** (`/erasure`) with the candidate reference. Recruiters can't. The request is audited against its own ID, never the reference.

**The period we promise is within 30 days.** The job (`process_erasure_requests()`) runs every hour, so in practice it is done within the hour.

For that candidate reference it deletes:

- **Assessment links:** every link issued for the reference, started or not.
- **The sessions** (the assessment record) and everything attached to them:
  - telemetry events
  - work files (solution, tests, notes)
  - assistant messages
  - code runs
  - session features (scores' inputs)
  - integrity flags
  - flag reviews (with their notes)
  - rubric marks
- **The placement** and everything attached to it:
  - start-date corrections
  - outcome emails sent (their records)
  - placement outcomes

**The audit log** is kept, but entries that pointed at the erased link, session, flag or placement now point at the erasure request instead.

**What the request keeps.** Afterwards the request holds only its ID, the agency, the date requested, the due-by date, the date erased and the result ("erased" or "nothing found"). The candidate reference is removed. The completion audit entry records the number of records of each type deleted, and whether a pooled copy had already been made.

**Who sees what.** StickHire staff see every request on **Erasure requests**, as IDs and dates only, with no agency or reference.

**Tested.** A test creates a candidate with every record type, erases them, and then searches every table for the reference, the session, the link, the placement and the flag. It finds none.

**What StickHire can't erase:**
- **Outcome emails already in the recruiter's mailbox.** They hold the role, the candidate reference and the start date. That's the agency's mail, under its own retention.
- **A pooled copy made before the request.** It can't be found.
- **Backups.** See below.

### Backups

**No backups exist yet**, because there is no production deployment.

The plan is automated database backups (for example Amazon RDS) kept for **35 days**. Deleted data would then stay in backups for up to 35 days and then be gone. A backup is never restored to recover one person's data.

The notice says "up to 35 days". Confirm this against the real setting before launch (`BACKUP_RETENTION_DAYS` in `src/lib/candidate-notice.ts`).

### Retention

| Record | Kept for | Change |
|---|---|---|
| `telemetry_events` | 90 days after the session ends | unchanged |
| `work_files`, `assistant_messages`, `code_runs` | Agency setting, default 90 days | unchanged |
| `assessment_sessions` with `session_features`, `integrity_flags`, `flag_reviews`, `rubric_marks`, and their started `assessment_links` | **Agency setting "keep assessments and scores", default 24 months, minimum 12, maximum 60**, from the session's end | new |
| `assessment_links` never started | 90 days after they expire | new |
| `placements` with corrections, prompts and outcomes | 12 months after the window ends. While pooling is on, a placement with a final outcome waits until it has been copied | changed |
| `audit_log` | 24 months, deleted only by the retention function | new |
| `erasure_requests` (finished) | 24 months after completion | new |
| `calibration_records` | While the product operates (from the technical design); cannot be found or erased | new |

**The minimum is 12 months.**
- A hire is usually placed within weeks of the assessment.
- The longest rebate window is 365 days.
- The agency needs the score and the outcome together to see anything.

**The guard against deleting too early.** The retention job never deletes a session that still has a placement. A placement exists until 12 months after its window ends, and until it is copied if pooling is on. So a session with an open or not-yet-copied placement is always kept, whatever the setting.

**How the audit log is deleted.** It stays append-only for the app, which has no UPDATE or DELETE privilege. The trigger now allows the owner to change it only while a transaction-local switch (`stickhire.audit_maintenance`) is on. Only the retention and erasure functions turn the switch on. A test shows the app still can't change the log with the switch on.

**What the audit log no longer copies.** Audit entries no longer copy rubric mark values or flag decisions, and the migration removed the copies already made. The audit log can outlive the marks, so it must not keep them.

### Candidate notice draft-3

The notice now says:

- **The pooled copy.** It is made about 30 days after the outcome. It holds bands only, the outcome and reason, and a code for the agency. It holds no name, reference or dates. It is coded ("pseudonymous"), and only StickHire staff see totals.
- **Erasure and the pooled copy.** A pooled copy can't be found again or deleted. An erasure request made before the copy stops it.
- **Assessment retention.** Assessments, scores, flags and marks are kept for the agency's setting.
- **The audit log** is kept 24 months.
- **Backups** keep deleted data for up to 35 days.
- **Erasure** happens within 30 days, with the list of what is erased.

**Still a draft.** The notice is still a draft for a data protection specialist. Sessions that started earlier keep the version they were shown.

**Pooling terms.** The pooling terms for agencies are in [`docs/pooling-terms-draft.md`](../pooling-terms-draft.md), also a draft for a data protection specialist.

## Alternatives considered

- **Removing the agency entirely.** The 40% share rule and the reports-given filter both need to tell agencies apart.
- **A plain hash of the agency ID** instead of a keyed one. Anyone could hash every agency ID and match the codes.
- **The key in the database** (for example pgcrypto with the key stored in a table). Anyone with a database dump would have the key.
- **Copying at the window end.** A 30-day wait lets corrections settle and gives erasure requests time to arrive.
- **Quarter or date fields** in pooled records. Dropped: they help match a record to a placement, and the report doesn't need them.

## Consequences

**Known limits:**
- **Database owner access.** Someone with owner access can still see Postgres system columns (`xmin`) linking a batch of pooled rows to the placements marked copied in the same transaction. They could also recompute bands while sessions exist. Controls: access to the owner role is limited and logged, and copies run in daily batches across agencies. This is one reason the records are called pseudonymous.
- **Small batches.** A small batch (one placement in a day) is matched more easily by anyone with owner access. Not addressed yet.
- **The report trusts the app.** It applies the reports-given threshold in the app, because only the app holds the key. The database function applies every other threshold.

**Still open:**
- Flag review notes are still free text. They are now deleted with the session.
- Deleting a whole agency is still not built. The audit log no longer blocks it after 24 months.
