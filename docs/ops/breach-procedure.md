# Personal data breach procedure

> **DRAFT, for review by a data protection specialist.** It must be checked against the data processing agreement with each agency before any real candidate data is processed.

Owner: Maritha Miracle, CTO.

## Roles

- **For candidate data in an agency's assessments, the agency is the controller and StickHire is the processor.** StickHire must tell the agency **without undue delay** after becoming aware of a breach (UK GDPR Article 33(2)). The agency decides whether to notify the ICO and the candidates.
- **For the pooled calibration records and StickHire's own staff accounts, StickHire is the controller.** StickHire must notify the ICO **within 72 hours** of becoming aware, unless the breach is unlikely to result in a risk to people (Article 33(1)). It must tell the people affected without undue delay if the risk is high (Article 34).

A breach is any security incident that leads to personal data being destroyed, lost, altered, disclosed or accessed without authority, by accident or on purpose. Examples:

- a candidate's work shown to another agency
- a lost laptop holding an export
- a misdirected outcome email
- a backup restored without re-applying erasures

## Timeline

The clock starts when StickHire becomes **aware**: when it is reasonably certain that a breach has happened, not when the investigation ends.

| When | What |
|---|---|
| At once | Contain it (below). Start the incident log entry with the time of awareness |
| Within 24 hours | Tell every affected agency (below). This gives the agency most of its own 72 hours |
| Within 72 hours of awareness | If StickHire is the controller for any of the data and the breach is not unlikely to cause a risk: notify the ICO. If not every fact is known, notify with what is known and follow up |
| As facts emerge | Update the affected agencies and, where notified, the ICO |
| Within 1 month | Review: cause, fix, and whether the DPIA needs updating |

## 1. Contain

- Revoke the access that caused it: rotate the leaked secret, deactivate the user, or block the route.
- If candidate links are exposed, revoke them. Agencies can reissue them.
- Keep evidence: logs, the audit log and the affected rows' IDs. Do not copy candidate content anywhere new.
- If a backup restore is involved, re-apply erasures ([runbook](runbook.md), section 3).

## 2. Assess

Answer these and write the answers in the incident log:

- Which agencies, and which data categories are affected? The categories are: work, telemetry, scores, flags, outcomes and staff emails.
- **How many records?** Use IDs and counts, never names.
- Is it still happening?
- What is the likely risk to candidates? Consider unfair hiring decisions, loss of opportunity, intrusion and identity exposure.
- Is a fix in place?

The audit log shows who viewed which candidate report and when (ADR 002). Use it to scope access breaches.

## 3. Tell each affected agency (StickHire as processor)

Write to the agency's privacy contact (agency settings), and to its admin if that is a different person. Include:

- what happened and when, and when StickHire became aware
- the data categories and approximate number of candidates and records
- the likely consequences
- what StickHire has done and will do
- a contact at StickHire for questions
- that the agency, as controller, decides on notifying the ICO and the candidates, and that StickHire will help with both

Don't contact candidates directly unless the agency asks StickHire to.

## 4. Notify the ICO (StickHire as controller)

- Only for data StickHire controls: the pooled records and StickHire's staff accounts.
- Use the ICO's breach reporting service within 72 hours of awareness.
- If the 72 hours are missed, give the reasons for the delay with the report.
- If the decision is **not** to notify, record why in the incident log.

## 5. Record

Every breach is recorded, whether or not anyone is notified (Article 33(5)). Record:

- the facts
- the effects
- the actions taken
- who was told and when

Location: the incident log ([runbook](runbook.md), section 9).

## Open points for the specialist

- Whether the agency contract should set a fixed deadline (for example 24 or 48 hours) instead of "without undue delay".
- Whether the pooled records, which are pseudonymous with no direct identifiers, are "unlikely to result in a risk" in a breach, or should always be notified.
- Who deputises for the CTO when the CTO is unavailable. StickHire has one technical founder.
