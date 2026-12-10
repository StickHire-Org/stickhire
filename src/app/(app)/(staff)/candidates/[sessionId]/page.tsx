import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { ReportBanner } from "@/components/report-banner";
import { db } from "@/db/client";
import { AppError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { getCandidateReport } from "@/lib/reports";
import { DECISION_LABELS, FLAG_GUIDANCE, FLAG_TITLES, flagSummary, innocentCauses } from "@/lib/scoring/flags";
import { requireUser } from "@/lib/session";
import { aiScoreText, formatDate, formatDuration, MARK_LABELS, WorkScoreSummary } from "../../report-format";
import { londonToday } from "@/lib/london";
import { recordPlacementAction } from "../../outcomes/actions";
import { OutcomeDefinitions } from "../../outcomes/definitions";
import { PlacementCard } from "../../outcomes/placement-card";
import { markAction, reviewFlagAction } from "./actions";

/** The printable report for one candidate's finished assessment. Agency staff only. */
export default async function CandidateReportPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const user = await requireUser("reports.view");
  const r = await getCandidateReport(db(), user, sessionId).catch((err) => {
    if (err instanceof AppError) notFound();
    throw err;
  });
  const canMark = can(user.role, "work.mark");
  const canReview = can(user.role, "flags.review");
  const canRecordOutcomes = can(user.role, "outcomes.record");
  const t = r.features?.timing ?? null;

  return (
    <main>
      <p className="no-print">
        <Link href={`/roles/${r.roleId}/report`}>Report for {r.roleTitle}</Link>
      </p>
      <ReportBanner />
      <h1>Candidate report</h1>
      <dl>
        <dt>Candidate reference</dt>
        <dd>
          <code>{r.candidateRef}</code>
        </dd>
        <dt>Role and task</dt>
        <dd>
          {r.roleTitle}: {r.templateName}, version {r.templateVersion} ({r.language})
        </dd>
        <dt>Finished</dt>
        <dd>
          {r.endedAt && formatDate(r.endedAt)} ({r.endReason === "time_expired" ? "time ran out" : "submitted"})
        </dd>
        <dt>Rules version</dt>
        <dd>{r.rulesVersion ?? "Not worked out yet"}</dd>
      </dl>

      <section aria-labelledby="work-heading">
        <h2 id="work-heading">Work score</h2>
        <WorkScoreSummary work={r.work} />
        <table>
          <caption className="visually-hidden">Rubric criteria</caption>
          <thead>
            <tr>
              <th scope="col">Criterion</th>
              <th scope="col">Weight</th>
              <th scope="col">Result</th>
              <th scope="col">Points</th>
            </tr>
          </thead>
          <tbody>
            {r.work.criteria.map((c) => (
              <tr key={c.index}>
                <td>
                  <strong>{c.name}</strong>
                  {c.description && <div>{c.description}</div>}
                </td>
                <td>{c.weight}</td>
                <td>
                  {c.basis}
                  {c.needsRecruiter && canMark && (
                    <ActionForm action={markAction.bind(null, r.sessionId)} label={`Mark ${c.name}`}>
                      <input type="hidden" name="criterionIndex" value={c.index} />
                      <label htmlFor={`mark-${c.index}`}>Your mark for {c.name}</label>
                      <select id={`mark-${c.index}`} name="mark" defaultValue="">
                        <option value="" disabled>
                          Choose a mark
                        </option>
                        {MARK_LABELS.map((label, value) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>{" "}
                      <button type="submit">Save mark</button>
                    </ActionForm>
                  )}
                </td>
                <td>{c.fraction === null ? "Not marked" : Math.round(c.weight * c.fraction * 10) / 10}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {r.marks.length > 0 && (
          <details>
            <summary>Marking history ({r.marks.length})</summary>
            <ul>
              {r.marks.map((m, i) => (
                <li key={i}>
                  {formatDate(m.at)}: {m.criterionName} marked {m.mark} by {m.marker}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section aria-labelledby="ai-heading">
        <h2 id="ai-heading">AI collaboration</h2>
        <p className="score" data-testid="ai-score">
          AI-collaboration score: {aiScoreText(r.ai)}
        </p>
        {r.ai && (
          <ul>
            {r.ai.components.map((c) => (
              <li key={c.name}>
                <strong>{c.name}:</strong> {c.detail}
              </li>
            ))}
          </ul>
        )}
        <p>The score is the average of the parts marked as scored that apply to this session.</p>
      </section>

      <section aria-labelledby="integrity-heading">
        <h2 id="integrity-heading">Integrity indicators</h2>
        {!r.timingSignalsEnabled ? (
          <p data-testid="work-alone">
            Timing signals were switched off for this candidate. Assessed on work alone: no timing measures were recorded and
            no flags can be raised.
          </p>
        ) : !t ? (
          <p>Not worked out yet.</p>
        ) : (
          <>
            <ul>
              <li>
                Pasted into the code editor: {t.pastedChars} characters; typed: {t.typedChars}
                {t.pasteRatio !== null && ` (${Math.round(t.pasteRatio * 100)}% pasted)`}.
              </li>
              <li>
                Typing rhythm: {t.minWindowStdDevMs === null ? "not enough typing to measure" : `smallest spread of key gaps ${t.minWindowStdDevMs} ms`}.
              </li>
              <li>
                Left the page {t.focusLeftCount} {t.focusLeftCount === 1 ? "time" : "times"}, {formatDuration(t.focusAwayMs)} in total.
                Information only: not a flag and not part of any score.
              </li>
            </ul>
            {r.flags.length === 0 && <p>No flags.</p>}
          </>
        )}
        {r.flags.map((f) => (
          <div key={f.id} className="flag" data-testid="flag">
            <h3>{FLAG_TITLES[f.rule]}</h3>
            <p>{flagSummary(f.rule, f.evidence)}</p>
            <p>Possible innocent causes: {innocentCauses(f.rule).join(", ")}.</p>
            <p>{FLAG_GUIDANCE}</p>
            <p>
              Current decision:{" "}
              <strong>{f.reviews[0] ? DECISION_LABELS[f.reviews[0].decision] : "Not reviewed yet"}</strong>
            </p>
            {f.reviews.length > 0 && (
              <details>
                <summary>Decision history ({f.reviews.length})</summary>
                <ul>
                  {f.reviews.map((v, i) => (
                    <li key={i}>
                      {formatDate(v.at)}: {DECISION_LABELS[v.decision]} by {v.reviewer}
                      {v.note && `: ${v.note}`}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {canReview && (
              <ActionForm action={reviewFlagAction} label={`Review: ${FLAG_TITLES[f.rule]}`}>
                <input type="hidden" name="flagId" value={f.id} />
                <fieldset>
                  <legend>Your decision</legend>
                  {(Object.keys(DECISION_LABELS) as (keyof typeof DECISION_LABELS)[]).map((d) => (
                    <label key={d} className="check">
                      <input type="radio" name="decision" value={d} required />
                      {DECISION_LABELS[d]}
                    </label>
                  ))}
                  <label htmlFor={`note-${f.id}`}>Note (optional; no personal details)</label>
                  <input id={`note-${f.id}`} name="note" maxLength={500} className="wide" />
                </fieldset>
                <p>
                  <button type="submit">Save decision</button>
                </p>
              </ActionForm>
            )}
          </div>
        ))}
      </section>

      <section aria-labelledby="placement-heading">
        <h2 id="placement-heading">Placement and outcome</h2>
        {r.placement ? (
          <>
            <PlacementCard p={r.placement} today={londonToday()} canRecord={canRecordOutcomes} />
            <OutcomeDefinitions />
          </>
        ) : canRecordOutcomes ? (
          <ActionForm action={recordPlacementAction.bind(null, r.sessionId)} label="Record a placement">
            <p>
              If this candidate was placed, record the start date. StickHire will ask whether the hire stayed at the end of
              the agency&apos;s rebate window. The window length is copied from the agency&apos;s settings now and does not
              change later.
            </p>
            <label htmlFor="startDate">Start date</label>
            <input id="startDate" name="startDate" type="date" required />{" "}
            <button type="submit">Record placement</button>
          </ActionForm>
        ) : (
          <p>Not placed.</p>
        )}
      </section>

      <section aria-labelledby="submitted-heading">
        <h2 id="submitted-heading">Submitted work</h2>
        {!r.files ? (
          <p>The work product has been deleted under the agency&apos;s retention setting. The scores above were kept.</p>
        ) : (
          <>
            <h3>Notes</h3>
            <pre className="work" data-testid="notes">{r.files.notes || "(No notes.)"}</pre>
            <h3>Solution</h3>
            <pre className="work">{r.files.solution}</pre>
            <h3>Tests</h3>
            <pre className="work">{r.files.tests}</pre>
          </>
        )}
        <h3>Test runs</h3>
        {r.runs.length === 0 ? (
          <p>None.</p>
        ) : (
          <ul>
            {r.runs.map((run, i) => (
              <li key={i}>
                {formatDate(run.createdAt)}: {run.kind === "submission" ? "hidden tests" : "candidate's tests"}, {run.status}
                {run.passCount !== null && ` (${run.passCount} passed, ${run.failCount} failed)`}
              </li>
            ))}
          </ul>
        )}
        <h3>Assistant conversation</h3>
        {r.messages.length === 0 ? (
          <p>None.</p>
        ) : (
          <ol>
            {r.messages.map((m, i) => (
              <li key={i}>
                <strong>{m.sender === "candidate" ? "Candidate" : "Assistant"}:</strong>
                <pre className="work">{m.content}</pre>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
