# Pooled calibration: terms for agencies

> **DRAFT** for review by a data protection specialist. Not for use with any agency until reviewed. Plain-language terms to go into the pilot agreement. The design is in [ADR 010](adr/010-pooling-and-protection.md).

## What is pooled

About 30 days after a placement's final outcome is recorded, StickHire makes a pooled copy holding only:

- the band the candidate's work score fell in (0–24, 25–49, 50–74, 75–100, or "incomplete")
- the band of the AI-collaboration score (the same bands, or "not applicable")
- the outcome (stayed, left, rebate) and the reason category, if any
- the version of the scoring rules
- a keyed code in place of the agency's name

It holds no name, candidate reference, session, template or date.

## What it is called

The pooled records are **pseudonymous, not anonymous**. The agency code is a keyed hash, and while the agency's own records exist the copies could in principle be matched back. Data protection law continues to apply to them.

## Roles

**The agency** is the controller of its candidates' data and decides on their requests.

**StickHire** is the processor for the agency's records. For the pooled set, StickHire's role and lawful basis are **to be confirmed by the data protection specialist**. The compliance framework says StickHire needs its own basis and a notice explaining it.

## Who sees the pooled results

StickHire staff only, for now, and only as totals per score band. A totals table is shown only when every threshold below is met. Agencies may see pooled results after a data protection review.

| Threshold | Value |
|---|---|
| Agencies in the pool, at least | 5 |
| Placements in the pool, at least | 30 |
| Placements per band, at least (otherwise "too few to say") | 5 |
| An agency's outcome reports given, at least (otherwise its records are left out) | 70% |
| Largest share of a band from one agency (otherwise "too few to say") | 40% |

## The agency's commitments

- Report outcomes honestly when asked, including people who left.
- Pass on candidates' erasure requests promptly, through the Erasure page.

## Erasure

StickHire deletes a candidate's records within 30 days of the agency's request.

A request made before the pooled copy stops the copy. A pooled copy made before the request can't be found afterwards, so it can't be deleted. The candidate notice says so.

Deleted data can remain in backups for up to 35 days. This is planned, and must be confirmed at deployment.

## How long the pooled records are kept

While the product operates. This is to be confirmed by the data protection specialist.
