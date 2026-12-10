# Build log

One entry per phase: date, what was built, why, and what is not done.

## 2026-12-10: Sandbox outage alerts

**Built**
- **A check every minute in the worker** (`sandbox-watch`) of the sandbox host's health, over the same TLS check, and of the run queue across agencies (`run_queue_stats()`, counts only).
- **Two alerts**, emailed to `OPS_ALERT_EMAIL` through the existing mail setup:
  - "Sandbox host is not answering": after 2 minutes of failed health checks
  - "Candidate test runs are stuck in the queue": a run has waited more than 5 minutes. This also catches a key pair that doesn't match.

  Each sends one email when it fires, a reminder every hour while it lasts, and one email when it clears. A blip sends nothing.
- **No personal data in alerts:** counts and times only, never a candidate, agency, run or code (tested).
- **No duplicate emails:** state lives in `ops_alerts` (one row per alert), and each email is sent with the row locked. Three workers checking at once send one email (tested).
- **A deployed worker refuses to start without `OPS_ALERT_EMAIL`.** Locally, alerts are logged only.
- **A heartbeat log line** (`sandbox_watch.checked`) for a CloudWatch alarm that catches a dead worker. It is documented in the runbook, not created.
- 6 integration tests. [ADR 013](adr/013-sandbox-outage-alerts.md) records the design.

**Why**
- **Email:** no new sub-processor, and it is enough for one founder at pilot scale.
- **The queue alert alongside the health check:** the host can answer health checks while every run fails.

**Not done**
- **The CloudWatch heartbeat alarm.** It is to be created with the rest of the infrastructure.
- **No escalation** beyond email.

## 2026-12-10: The remote sandbox runner (after Phase 7)

**Built**
- **The sandbox host** (`pnpm sandbox:serve`, `src/sandbox-host/`): a small HTTP server that runs code in the existing Docker sandbox.
  - It receives only the language, the solution, the tests and whether they are hidden. It never gets a run, session, agency or candidate ID.
  - It logs the status and duration, never code or output.
  - It runs at most 2 runs at once and answers "busy" beyond that.
- **It refuses to start with any of the app's secrets in its environment.** On a deployed host, it also refuses to start without gVisor, its TLS files or the pinned images already on the machine.
- **Signed requests.**
  - The worker signs each request with an Ed25519 private key. The sandbox host holds only the public key, which is not a secret.
  - A changed body, a request more than 60 seconds old or a replayed nonce is refused.
  - `pnpm sandbox:keys` makes a key pair.
- **TLS with a private CA.** The worker checks the sandbox host's certificate, so code is encrypted on the way and results can't be faked. The host's TLS key is a root-only file. It is the one documented exception to "no secrets on the sandbox host".
- **Outages.**
  - If the sandbox host is down, busy, or refuses the signature or certificate, the run goes back to the queue with its attempt given back (`release_code_run()`, migration 0016). The worker waits 5 seconds before claiming again.
  - Candidates never see an error for code that did not run, and an outage never uses up a submission run's attempts.
- **A deployed worker refuses to start without the sandbox host** (https, the CA file and the signing key), so the machine with the database credentials never runs candidate code. The gVisor check moved to the sandbox host.
- **Tests:**
  - 10 integration tests: signing, tampering, replay, size and shape limits, busy, down, trusted and untrusted TLS, a real Docker run through the host, and an outage then recovery with one score.
  - 6 unit tests for the start-up rules.
  - **The end-to-end suite now sends every run through the sandbox host**, with the app's secrets cleared from its environment, so CI checks the whole path.
- [ADR 012](adr/012-remote-sandbox-runner.md) records the design. ADR 011, the runbook and the pentest scope are updated.

**Why**
- **The public key on the host:** you set the rule that the sandbox host holds no secrets. A shared HMAC key would break it.
- **TLS:** network encryption alone can't prove a result came from the sandbox host.
- **Giving the attempt back:** an outage says nothing about the candidate's code.

**Not done**
- **No cloud resources exist:** no sandbox host machine, security groups, private CA or certificates. Certificate rotation is manual (runbook).
- **No alert yet** on `sandbox.unavailable` or a growing queue.
- **The nonce list is in memory.** After a restart within 60 seconds, a captured request could be replayed once, re-running code the worker already sent. Accepted.
- **Still open:** the DPIA, the AI provider (an open data-transfer risk) and the penetration test.

## 2026-12-10: Phase 7, hardening

**Built**
- **Rate limits** in a Postgres table, on sign-in (per email and per IP), candidate links, the candidate workspace API (per link and per IP), the outcome email page and CSP reports.
  - IPs are stored only as a keyed hash.
  - Rows are deleted daily by the retention job.
  - The client IP is read only from the trusted proxy header's last entry.
- **Content Security Policy.** App pages get a fresh nonce per request with `strict-dynamic`, and no `unsafe-inline`. The static marketing pages get a fixed, looser policy.
  - Reports go to `/api/csp-report`, logged with tokens masked.
  - The policy is report-only until `CSP_MODE=enforce`.
  - The end-to-end suite fails any test that triggers a violation. It passes in both modes (21 of 21 enforced), and a sanity test proves the detector catches a real violation.
- **HSTS**, starting at 5 minutes, over HTTPS only.
- **Sandbox.**
  - gVisor (`runsc`) is required on a deployed server: the worker refuses to start without it. Local development and CI use plain Docker.
  - Images are pinned by digest (`pnpm sandbox:pull`).
  - Each agency may have at most 2 runs going at once (`MAX_RUNS_PER_AGENCY`). Claims are serialised with an advisory lock.
- **Safe to repeat.**
  - Stuck submission runs are requeued (up to 3 attempts), and a late result from a presumed-dead worker is dropped.
  - A job every 5 minutes scores sessions whose scoring was missed.
  - Integration tests run recovery concurrently and repeatedly: one score, one set of telemetry, and one outcome email.
- **Erasure after a backup restore.**
  - A keyed restore code (not the candidate reference) is kept for 40 days after each erasure, then deleted.
  - `pnpm erasure:restore export` and `reapply` re-erase anyone a restore brings back. It is tested with a simulated restore, and is safe to run twice.
  - The notice (draft-4) and the erasure page say backups keep deleted data for up to 35 days and that a restore re-applies deletions.
- **Start-up checks.** With `DEPLOY_ENV` set, the app refuses to start without https, verified database TLS, SMTP TLS and the trusted IP header, or with relaxed rate limits. Messages name the setting, never its value.
- **Logs** are JSON lines with emails, database row details and long tokens removed. `/api/health` answers without details.
- **Dependencies.**
  - `nodemailer` was upgraded to 10.6.6, above every patched version in its advisories. Sign-in emails were tested end to end after the upgrade.
  - CI fails on high or critical advisories. An exception needs an advisory ID, a reason and an expiry within 90 days.
- **Load test** (`pnpm load:test`, synthetic data only) reports latency per step, uptime, time to score and cost per session, AI included. Costs are computed only from prices supplied to the run.
- [ADR 011](adr/011-deployment-and-hardening.md): the deployment settings (AWS London only, encrypted RDS with 35-day backups, TLS, least-privilege IAM, a separate sandbox host) and the hardening above.
- Drafts for a data protection specialist in `docs/ops/`:
  - the [runbook](ops/runbook.md)
  - the [breach procedure](ops/breach-procedure.md): agencies told without delay, ICO within 72 hours where StickHire is controller
  - the [penetration test scope pack](ops/pentest-scope.md): staging with synthetic data only

**Load test results** (measured, not targets)
- **Machine:** a 2016 laptop (Intel i7-6820HQ, 4 cores and 8 threads, 16 GB, macOS 12), with the production build, the worker and Postgres in Docker on the same machine.
- **Run:** 20 synthetic sessions, 5 at a time, on 2026-12-10. All 20 completed, with no errors and no non-200 responses.
- These are figures from one laptop on one run, not production figures.

| Step | p50 | p95 | max |
|---|---|---|---|
| Open the candidate page | 83 ms | 429 ms | 430 ms |
| Autosave | 38 ms | 98 ms | 128 ms |
| Telemetry batch (200 events) | 85 ms | 188 ms | 212 ms |
| Assistant message (placeholder) | 32 ms | 50 ms | 84 ms |
| Test run, request to result (sandbox) | 4.3 s | 6.4 s | 6.9 s |
| Submit | 46 ms | 88 ms | 114 ms |

- **Uptime:** 42 health checks during the run, 0 failures, p95 19 ms.
- **Scoring:** all 20 sessions were scored within 3 seconds of the load ending.
- **Sandbox:** 60 runs, 3.9 seconds of run time per session.
- **AI:** about 205 input and 152 output tokens per session. This is an estimate at 4 characters per token, from what a provider would be sent. The assistant is a placeholder, so real replies, and costs, will differ.
- **Cost per session:** not computed. No prices were supplied, and none are invented. Supply them to the script when the hosting and the AI provider are chosen.

**Why**
- **Postgres for rate limits:** no Redis to run and secure at pilot scale.
- **Hashed IPs:** an IP address is personal data.
- **Report-only first:** one missed inline style would break a page.
- **Restore codes, not references:** a restore must not resurrect erased data, and the code itself must not identify anyone.
- **Attempt numbers on runs:** a retry can never double-score.

**Not done**
- **No cloud resources exist.** Nothing is deployed, and no backups exist yet.
- **The remote sandbox runner is not built.** Today the worker that runs Docker also holds the database credentials. That is acceptable locally and in CI, and **production is blocked until the separate sandbox host and its runner exist** (ADR 011).
- **The AI assistant provider** is not chosen. It is an open data-transfer risk.
- **The penetration test** is scoped, not booked. No supplier has been contacted.
- **Still to record before go-live:** the backup location for `AUTH_SECRET` and `POOLING_KEY`, and the incident log location.
- **Outcome emails:** if the commit fails after the mail server accepts an email, the email is sent again the next day. Accepted and documented.
- **Not configured:** a WAF and alerting on `csp.violation` and health checks.
- The DPIA is not done. Every new document is a draft for a data protection specialist.

## 2026-12-10: Phase 6, pooling and protection

**Built**
- **Pooled calibration records.** They are pseudonymous, not anonymous, and no page or notice says anonymous (a test checks every page). Each record holds:
  - the work score band and the AI score band (bands only, never the score)
  - the outcome and reason category
  - the rules version
  - a keyed agency code: HMAC-SHA256 of the agency ID under `POOLING_KEY`

  Records have random IDs and no timestamps, and are inserted shuffled. There is no session, candidate, agency, template or date field.
- **The key** lives only in the app's environment: not in the database or the repo, and never logged. The CTO holds the backup (ADR 010). A test searches every table and the console output for the key and finds nothing.
- **The copy** runs daily, 30 days after a placement's final outcome is first recorded, in one transaction across agencies. An erasure request made first stops the copy, enforced by row locks and a re-check. Placements get a `copied` flag with no date.
- **Access.** The app role can insert pooled records but not read, change or delete them (tested). The only way out is a database function that returns per-band counts.
- **Pooled report** for StickHire staff only (`/pooling`). It shows the stay rate by band with 95% Wilson intervals, and "left for another offer" separately. Agencies get access only after a data protection review.
- **Thresholds,** all in one append-only settings table: every change is recorded with who and why, and audited. Below any threshold the report shows nothing, or "too few to say" for that band, never a rate:
  - at least 5 agencies and 30 placements in the pool
  - at least 5 placements per band
  - only agencies with at least 70% "reports given"
  - no agency more than 40% of a band

  The database refuses anything looser than these values.
- **Erasure.** An agency admin raises a request with the candidate reference (`/erasure`). An hourly job deletes every record type for that reference: links, sessions, telemetry, work, assistant messages, code runs, features, flags, flag reviews, marks, placements, corrections, outcome emails and outcomes. The promise is "within 30 days".
  - Audit entries are kept but re-pointed at the request.
  - The request then keeps only its ID, dates and result.
  - Staff see IDs and dates only (`/erasure-requests`).
  - A test checks that nothing anywhere links back.
- **Retention.**
  - **Assessments.** A new agency setting, "keep assessments and scores", defaults to 24 months (minimum 12, maximum 60). It never deletes a session that still has a placement, and placements wait to be copied while pooling is on.
  - **Unstarted links** are deleted 90 days after they expire.
  - **Audit log:** 24 months. It is deletable only by the retention function, and the app still can't change it.
  - **Audit metadata** no longer copies rubric marks or flag decisions; existing copies were removed.
- **Candidate notice draft-3.** It covers the pooled copy (and that it can't be found or erased once made), assessment retention, the audit log, erasure within 30 days and what is erased, and backups (up to 35 days, planned). It is still a draft.
- **Pooling terms** for agencies: [docs/pooling-terms-draft.md](pooling-terms-draft.md), a draft.
- **Source documents.** The technical design's pilot terms said "consents to pooled anonymised use". They now say pseudonymous. The compliance framework notes that StickHire's pooled records are pseudonymous.
- **Feature flag.** `POOLING_ENABLED` (off by default) gates the copy and the report.
- **Scripts.** `pnpm erasure:run` runs the erasure job by hand.
- [ADR 010](adr/010-pooling-and-protection.md) records the design.

**Why**
- **Keyed code.** It keeps agencies apart (for the 40% rule and the reports-given filter) without naming them. A plain hash could be reversed by hashing every agency ID.
- **The 30-day wait** lets corrections settle and gives erasure requests a chance to stop the copy.
- **Staff only** until a data protection review.
- **The 12-month minimum** covers the longest rebate window. The placement guard covers late hires.

**Not done**
- **No backups exist yet.** The 35 days in the notice is the planned setting, to confirm at deployment.
- **The key's backup location** must be recorded in the operations runbook before pooling is switched on in production.
- **Database owner access.** Someone with it can still link a copy batch to its placements through Postgres system columns, or by recomputing bands while sessions exist. Small batches make this easier. Documented in ADR 010, not addressed.
- **The reports-given threshold** is applied in the app (only the app holds the key). The database function applies the rest.
- **Agency deletion** is not built. Flag review notes are still free text, now deleted with the session.
- The notice and the pooling terms are drafts for a data protection specialist. The lawful basis for the pooled set is to be confirmed.

## 2026-12-10: Phase 5, outcome loop

**Built**
- **Placements.** A recruiter records a placement, with a start date, from the candidate's report. The agency's rebate window (a new setting, default 90 days) and its day-30 choice (a new setting, off by default) are copied onto the placement, so changing the settings later never alters it.
- **Outcome emails.** A daily job at 08:00 London time emails the recruiter who placed the candidate at the end of the window, and at day 30 if that was on. It sends one reminder after 7 days and stops asking once someone has left. If that recruiter has been deactivated, the email goes to the longest-standing agency admin. Emails carry the role, the candidate reference and the start date, never a name.
- **A link scanners cannot trigger.** The email link opens a page with the definitions and three buttons. Opening it (a GET) records nothing; only a button press does, once. The audit entry says "via email link". Corrections need sign-in. An integration test and an end-to-end test prove that GET requests record nothing.
- **Outcomes** are append-only: corrections add a row and the latest counts, with the history shown. Reasons come from a fixed list with no free text: required for "left" and "rebate", refused for "stayed". "Stayed", "Left" and "Rebate" are defined on screen.
- **Reports given.** The agency sees its own rate on **Outcomes**. StickHire staff see every agency's counts on **Reports given**, through a database function that returns counts only. Both pages are audited.
- **London time.** Every date and deadline uses Europe/London, including dates on pages built earlier, which used to be shown in UTC.
- **Only hired people get outcomes.** The report banner and the Outcomes page both say so.
- `pnpm outcomes:send` runs the email job by hand.
- [ADR 009](adr/009-outcome-loop.md) records the design.

**Why**
- The window is copied onto each placement because changing a setting must not silently move existing deadlines.
- Buttons instead of one-click links, because mail scanners open links on their own.
- The response rate is watched because agencies may skip reporting failures.

**Retention and notice (confirmed and built)**
- Placements, their outcomes, sent emails and corrections are deleted 12 months after the window ends, by the daily retention job. The session and its scores are kept.
- Audit entries for outcomes no longer copy the result or reason, so nothing about the outcome outlives that deletion.
- **Candidate notice draft-2.** It covers the start date, outcomes and reasons, and their 12-month retention. It says the agency decides who to hire, not StickHire.
- The records are pseudonymous (they carry the candidate reference), so the notice says "in a form that does not show your name", not "with names and agency details removed".
- The notice is still a draft for a data protection specialist. Sessions that started earlier keep draft-1, which is recorded on each session.
- **Start-date corrections.** A correction is a new record with an audit entry, and the placement row is never edited. The window moves with it, and a moved checkpoint is asked about again on its new date.
- **Retention inventory.** ADR 009 lists every record linked to a candidate and its retention, and five places where these don't fit together.

**Not done**
- No calibration and no scores-against-outcomes view (Phase 6).
- **Must decide before any pilot** (ADR 009, "Where these don't fit together"):
  - scores have no agency retention setting
  - sessions and links are never deleted
  - flag notes are free text
  - the audit log is kept forever and blocks deleting an agency
  - there is no erasure process yet
- No ATS integration. Every placement needs a finished assessment.

## 2026-12-10: Phase 4, scoring and integrity

**Built**
- **Rubric markers.** Each rubric criterion is marked by the hidden tests (the share that pass) or by a recruiter (0 to 4), chosen per criterion in the template form. A template is refused if a criterion relies on hidden tests it does not have. Criteria saved before this phase are marked by a recruiter.
- **Work score.** It is the weighted sum out of 100, shown only when every criterion has a mark. Until then it reads "Incomplete", with the points so far, what they are worth, and no total. If the hidden tests error or time out, the criterion passes to a recruiter instead of scoring 0.
- **AI-collaboration score.** It averages two parts: testing after inserting assistant code, and reworking inserted code. Prompt specificity is shown as information only. Handling of flawed suggestions is "not measured". The score is "not applicable" when the assistant was not available, not used, or its code was not inserted.
- **Integrity flags.**
  - Two rules, applied only when timing signals were on: paste ratio over 40% (with at least 200 characters pasted) and very even typing rhythm (standard deviation under 2 ms over 100 key gaps).
  - Each flag starts "Worth a look", lists possible innocent causes (voice dictation, assistive technology, pasting from the candidate's own notes, and more) and says it changes no score. A test scans the wording and the report pages for words that imply cheating.
  - Time away from the page is information only.
- **Stored features.** The worker works out features and flags once the hidden tests finish, or at the end of the session if the task has none. They are stored with a rules version (`rules-1`), because raw telemetry is deleted after 90 days.
- **Append-only human decisions.** Recruiter marks and flag decisions add rows and never overwrite. The latest counts, and the history is shown. The app role cannot edit or delete marks, decisions, features or flags.
- **Notes box** in the candidate workspace. Its placeholder asks candidates to leave out personal details (name, email, phone).
- **Reports for agency staff only:**
  - a printable candidate report
  - a role report (unranked, in the order candidates finished)
  - a "Flags to review" queue
- Every report opens with "Prototype rules, not validated. A person makes the decision." Opening a report, marking and reviewing are audited. New permissions: `reports.view` and `work.mark` (agency admin and recruiter).
- [ADR 008](adr/008-rules-based-scoring-and-integrity-flags.md) records the design.

**Why**
- No solely automated decisions: a person marks what the tests cannot, a person reviews every flag, and flags never feed a score.
- Rules-based and versioned, so every number can be explained and reproduced.

**Retention of notes**
- Notes follow the work-product (submission) rule: the agency's work retention setting, default 90 days. They do not follow the 90-day raw-telemetry rule, because notes are assessed work, like the code. Features, flags, marks and decisions are kept with the agency record, per the compliance framework.

**Not done**
- No calibration. The thresholds have not been validated, and no outcome data exists yet (Phase 5).
- Handling of flawed suggestions is not measured.
- If the worker dies during a hidden-test run, that session's features are not worked out, and the report says "Not worked out yet". A retry job is for Phase 7.
- Candidates see no results in the app. Candidate access and review requests go to the agency's privacy contact.
- Prompt specificity is a simple name match. It is information only.

## 2026-12-09: Phase 3, sandbox and telemetry

**Built**
- **The code sandbox** ([ADR 005](adr/005-code-sandbox.md)). Candidate code runs on the server in a throwaway Docker container with:
  - no network and a read-only file system
  - an unprivileged user with all capabilities dropped
  - limits on time (15 s), memory (256 MB), CPU, processes and output size
- **A worker process**, `pnpm worker`, separate from the web app and the only process that talks to Docker. It:
  - takes runs from the `code_runs` table
  - ends sessions whose time is up, every minute
  - deletes data past retention, daily
- **Templates now hold a language** (Python or JavaScript), starter code, starter tests and hidden tests. Hidden tests are never sent to the browser.
- **The candidate workspace**: the task, the solution and test files, Run tests with the result and output, the AI assistant, a timer, autosave every 10 seconds, and submit with a confirmation. When the time runs out, the work is submitted automatically.
- **Deadlines.** A session's deadline is its start plus the task's time limit, with 30 seconds' grace for the last save. After that, requests are refused and the session ends as "time expired", at the deadline. This settles ADR 003's open question.
- **On submission**, the hidden tests run in the sandbox against the final code. The results are stored for the recruiter (shown in Phase 4) and not shown to the candidate.
- **Telemetry, following the data schema document:**
  - The browser sends KEY (category, dwell, flight, area), PASTE (length, area) and FOCUS (hidden or visible).
  - The server writes RUN (status, duration), TEST_RESULT (pass and fail counts) and ASSISTANT (prompt, reply or insert, with its length).
  - No key values, pasted text, code or prompts are ever stored in telemetry.
  - The server rejects any event with an extra field and drops events timed outside the session. It caps events at 500 per batch and 50,000 per session.
- **The assistant conversation** is stored as work product (`assistant_messages`). Inserting a suggestion is recorded as a length only.
- **Retention.** Telemetry is deleted 90 days after the session ends. Work (files, conversation and run snapshots) is deleted after the agency's setting. Each deletion is written to that agency's audit log.
- **Database protections:**
  - Telemetry and the conversation are append-only for the app.
  - Work files cannot be deleted by the app.
  - A run's code snapshot cannot be changed.
  - All new tables have row-level security.
- **Demo data.** The demo task is now a real synthetic one: a Python function with a discount bug, with starter tests and 4 hidden tests.

**Why some things are the way they are**
- **Server-side sandbox, not the browser.** Running code in the browser would mean sending the hidden tests there, and results could be faked. See ADR 005 for the options rejected.
- **The run queue is a table, not Redis.** A run is already a database row, and `FOR UPDATE SKIP LOCKED` makes it a safe queue. It is one less service to run and secure.
- **Telemetry is append-only.** Telemetry is evidence for integrity flags, so the app can add to it but not change it. Only the retention job deletes it.

**Bugs found and fixed during the phase**
- Telemetry events with an extra field (such as a key value) were silently stripped instead of rejected. The strict check was on the batch, not on each event. Each event is now strict, and a test sends a key value and expects a refusal.
- Invalid input to the candidate functions threw before returning a promise, so callers' error handling could miss it. They are now all async.
- The Python result parser read failure counts from anywhere in the output, so a candidate's code could print `failures=9` and change its own result. It now reads only unittest's final status line.
- Browser tests ran in parallel and raced for the same user's sign-in email. They now run one at a time.

**Tests**
- 148 unit and integration tests, all passing. New ones cover:
  - Sandbox limits against real containers: network blocked, unprivileged user, read-only file system, timeout, memory, process limit and output cut-off.
  - Autosave, the strict telemetry schema, timing signals off, out-of-window events and caps.
  - Runs: one at a time, result telemetry, snapshots that cannot change, crash handling.
  - The assistant: lengths only in telemetry, refused when off, and the conversation cannot be changed.
  - Ending a session: submission with a real hidden-test run, deadline and grace, and the worker's sweep.
  - Retention by date, and the output parsers.
- 9 browser tests, all passing. The new one covers a candidate's full journey with the real worker and sandbox: start, run a failing test, fix the bug and pass, use the assistant and insert its code, submit. The recruiter then sees the session as completed.

**Differences from the documents**
- FOCUS events store only the visibility state. The document's draft also sends `taskId`, but a session has one task, so the session already identifies it.
- With timing signals switched off, no KEY, PASTE or FOCUS events are captured at all. RUN, TEST_RESULT and ASSISTANT still are, because they are about the work, not the person's typing.
- The documents place the workspace in a "sandboxed iframe". It is a normal page with strict headers, because candidate code never runs in the browser (ADR 005). Please confirm this is acceptable.

**Not done**
- **A real AI assistant.** It is a labelled placeholder until the provider is chosen.
- **A proper code editor.** The workspace uses plain text areas.
- **Recruiter views** of runs, work and hidden-test results come in Phase 4, with scoring.
- **Phase 7 hardening:** gVisor or a separate sandbox host, images pinned by digest, and per-agency run limits.
- **The erasure workflow** (deleting one candidate's data on request) is still to come. This phase only adds deletion by retention date.

**Open questions**
- Which AI assistant provider and model? It needs a UK or EU hosting region, a no-training-on-prompts commitment, and a transfer mechanism if data leaves the UK. The compliance framework's sub-processor list and the candidate notice must name it.

## 2026-12-09: Phase 2, agency flow

**Built**
- **Job roles**: the positions an agency is hiring for. They can be archived, which closes their assessments.
- **Versioned task templates** ([ADR 004](adr/004-versioned-task-templates-and-assessments.md)): instructions, time limit (30 minutes by default), whether the AI assistant is on, and a rubric of up to 10 criteria whose weights add up to 100. Editing writes a new version, and the database refuses changes to existing versions.
- **Assessments**: a job role paired with one fixed template version. This is the "role simulation version" that `assessment_sessions.assessment_id` refers to, and its foreign key now exists.
- **Inviting candidates.** StickHire generates the pseudonymous `candidate_ref`, and the link is shown to the recruiter once. Recruiters can switch timing signals off in advance as a reasonable adjustment. They see each link's status (not started, in progress, completed, expired, revoked) and can revoke or reissue links. Reissuing keeps the candidate reference and the adjustment, and leaves the candidate with exactly one working link.
- **Candidate notice screen.** It covers every point the compliance framework lists for the notice. The candidate confirms they have read it and can switch timing signals off without giving a reason. Nothing starts until they press Start. The session records the notice version and when it was acknowledged. A refresh in the same browser resumes the session; another browser sees "already started".
- **Agency settings**, for admins only: the privacy contact email shown in the notice, and how long work is kept (default 90 days, 1 to 365). Candidates cannot be invited until the privacy contact is set.
- Row-level security on all the new tables. The app may only close an assessment, not change its role or version, and may only change an agency's two settings.
- The synthetic seed now includes a privacy contact and one demo role, task and assessment per agency.

**Why some things are the way they are**
- **Notice, not consent.** The brief says "consent screens", but the compliance framework says consent is usually not an appropriate basis for candidates, and that assessment likely rests on the agency's legitimate interests with a clear notice. The candidate therefore confirms they have *read* the notice. The optional "keep my results for future roles" consent the framework mentions is not built, because nothing would use it yet.
- **No free-text candidate name or label.** Candidates are identified to StickHire only by the generated reference, so recruiters cannot type names into StickHire by mistake. The agency keeps the link between the reference and the person.

**Bugs found and fixed during the phase**
- After a validation error, forms cleared everything the user had typed (React 19 resets forms after an action). Forms now keep their values on error and clear on success. A browser test covers this.
- When a page showed two issued links, the second had no accessible label because both used the same HTML id. Each now gets a unique id.
- Reissuing from an old, already-revoked link could leave a candidate with two working links. Reissue now revokes every unused link the candidate holds for that assessment.

**Tests**
- 99 unit and integration tests, all passing. New ones cover agency isolation on the new tables, immutable template versions, two edits at the same moment, rubric validation, settings permissions, the notice-first start, notice version changes, timing-signal adjustments, closed assessments, reissue, and a check that no candidate name or email column exists.
- 8 browser tests, all passing. New ones cover the recruiter-to-candidate journey (create template, role, assessment, invite, notice, start, refresh to resume, second browser refused, status shown to the recruiter), revoke and reissue, and settings being admin-only.

**Not done**
- The candidate workspace (editor, AI assistant, submission, telemetry) is Phase 3. After starting, candidates see the instructions and a placeholder.
- Task language, starter code and tests are not part of a template yet. They depend on the sandbox design (Phase 3 ADR).
- The notice is marked **draft**. The wording, and the AI assistant provider named in it, must be confirmed by a data protection specialist before any real candidate sees it.
- The retention settings are stored and shown in the notice, but deletion is not enforced yet (Phases 3 and 6).

**Open questions**
- Should templates also come from a StickHire library shared across agencies, or stay agency-owned only? At the moment they are agency-owned.
- How long a started session may be resumed (from ADR 003). Answered in Phase 3.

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
