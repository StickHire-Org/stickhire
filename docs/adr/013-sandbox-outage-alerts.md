# ADR 013: Sandbox outage alerts

- Status: Accepted for the code. The CloudWatch alarm below is a setting to apply at deployment (ADR 011), not created yet.
- Date: 2026-12-10
- Decided by: Maritha Miracle, CTO

## Context

With the remote sandbox (ADR 012), an outage of the sandbox host doesn't lose anything. Runs go back to the queue, and candidates see their run as queued. That makes an outage easy to miss: nothing errors, candidates just wait. ADR 012 left alerting open.

## Decision

**The worker checks the sandbox every minute** (pg-boss job `sandbox-watch`, `src/lib/ops-alerts.ts`). It checks two things:

- the sandbox host's `/health`, over the same TLS check against the private CA as runs, with a 5-second limit
- the run queue across agencies, as counts and an age only: `run_queue_stats()` in `drizzle/0018`

**There are two alerts:**

| Alert | Fires when | Why |
|---|---|---|
| Sandbox host is not answering | The health check has failed for 2 minutes | A restart or a blip sends nothing |
| Candidate test runs are stuck in the queue | A run has waited more than 5 minutes | Catches what the health check can't: a key pair that doesn't match, runners that are all stuck, or a host that answers health checks but not runs |

**Each alert:**

- emails `OPS_ALERT_EMAIL` when it fires
- sends a reminder every hour while it lasts
- sends one email when it clears
- is logged as `ops_alert.firing` or `ops_alert.resolved` either way

An alert that clears before anyone was told sends nothing.

**Email goes through the existing mail setup** (Amazon SES in London in production). No new service or sub-processor is added.

**The emails hold counts and times only:**

- how many runs are waiting, and the longest wait
- when the alert started

There is no candidate, agency, run ID or code. A test checks this.

**No duplicate emails.** State lives in `ops_alerts`, one row per alert, with no agency data. Each email is sent inside the transaction that records it, with the row locked. Several workers checking at the same moment send one email (tested). The residual risk is the same as for outcome emails (ADR 011): if the commit fails after the mail server accepted an email, it can be sent again a minute later.

**A deployed worker refuses to start without `OPS_ALERT_EMAIL`.** Locally, alerts are logged only.

**A dead worker can't alert.** It is the worker that checks. So every check also logs a heartbeat, `sandbox_watch.checked`. **At deployment**, set up:

- a CloudWatch metric filter on that event
- an alarm when it is missing for 5 minutes (missing data counts as breaching)
- an SNS email to the same address

It is recorded here and in the runbook, and not created, like the rest of ADR 011.

## Options rejected

1. **A paging or chat service** (PagerDuty, Slack). It would be another sub-processor to list and contract for. Email is enough for one founder at pilot scale. Revisit with an on-call rota.
2. **Alerting only through CloudWatch.** It wouldn't work until the cloud resources exist, couldn't be tested here, and can't see the queue.
3. **Alerting on every `sandbox.unavailable` log line.** It is noisy: every blip would page.
4. **Keeping state in memory.** Each worker would send its own email, and a restart would forget an alert that was already sent.

## Not done

- **The CloudWatch heartbeat alarm.** It is to be created with the rest of the infrastructure.
- **No escalation** if nobody reads the email. One founder.
