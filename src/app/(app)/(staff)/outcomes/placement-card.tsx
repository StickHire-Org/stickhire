import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { OUTCOME_REASONS, OUTCOME_RESULTS } from "@/db/schema";
import { formatDateTime, formatDay } from "@/lib/london";
import { REASON_LABELS, RESULT_LABELS } from "@/lib/outcome-wording";
import type { CheckpointView, PlacementView } from "@/lib/outcomes";
import { correctStartDateAction, recordOutcomeAction } from "./actions";

function current(c: CheckpointView, today: string): string {
  const latest = c.history[0];
  if (latest) return `${RESULT_LABELS[latest.result]}${latest.reason ? `: ${REASON_LABELS[latest.reason]}` : ""}`;
  if (today < c.dueDate) return `Not due until ${formatDay(c.dueDate)}`;
  return c.emailed ? "Waiting for an answer (emailed)" : "Due: waiting for the email";
}

/** One placement: its checkpoints, their answers and history, and a form to record or correct. */
export function PlacementCard({ p, today, canRecord }: { p: PlacementView; today: string; canRecord: boolean }) {
  return (
    <section id={`placement-${p.id}`} aria-labelledby={`placement-heading-${p.id}`} className="flag">
      <h3 id={`placement-heading-${p.id}`}>
        <Link href={`/candidates/${p.sessionId}`}>
          <code>{p.candidateRef}</code>
        </Link>{" "}
        {p.roleTitle}
      </h3>
      <p>
        Started {formatDay(p.startDate)}. Rebate window {p.rebateWindowDays} days, ending {formatDay(p.windowEndDate)}.
      </p>
      {p.corrections.length > 0 && (
        <details>
          <summary>Start date corrected ({p.corrections.length})</summary>
          <ul>
            {p.corrections.map((c, i) => (
              <li key={i}>
                {formatDateTime(c.at)}: set to {formatDay(c.startDate)} by {c.correctedBy}
              </li>
            ))}
            <li>First recorded as {formatDay(p.recordedStartDate)}</li>
          </ul>
        </details>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">Checkpoint</th>
            <th scope="col">Date</th>
            <th scope="col">Outcome</th>
          </tr>
        </thead>
        <tbody>
          {p.checkpoints.map((c) => (
            <tr key={c.checkpoint}>
              <td>{c.label}</td>
              <td>{formatDay(c.dueDate)}</td>
              <td>
                <span data-testid={`outcome-${c.checkpoint}`}>{current(c, today)}</span>
                {c.history.length > 0 && (
                  <details>
                    <summary>History ({c.history.length})</summary>
                    <ul>
                      {c.history.map((h, i) => (
                        <li key={i}>
                          {formatDateTime(h.at)}: {RESULT_LABELS[h.result]}
                          {h.reason && ` (${REASON_LABELS[h.reason]})`} by {h.recordedBy},{" "}
                          {h.source === "email_link" ? "via email link" : "signed in"}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canRecord && (
        <details>
          <summary>Record or correct an outcome</summary>
          <ActionForm action={recordOutcomeAction.bind(null, p.id)} label={`Record an outcome for ${p.candidateRef}`}>
            <label htmlFor={`checkpoint-${p.id}`}>Checkpoint</label>
            <select id={`checkpoint-${p.id}`} name="checkpoint" defaultValue={p.checkpoints.at(-1)?.checkpoint}>
              {p.checkpoints.map((c) => (
                <option key={c.checkpoint} value={c.checkpoint}>
                  {c.label} ({formatDay(c.dueDate)})
                </option>
              ))}
            </select>
            <fieldset>
              <legend>Outcome</legend>
              {OUTCOME_RESULTS.map((r) => (
                <label key={r} className="check">
                  <input type="radio" name="result" value={r} required />
                  {RESULT_LABELS[r]}
                </label>
              ))}
            </fieldset>
            <label htmlFor={`reason-${p.id}`}>If the person left: the main reason</label>
            <select id={`reason-${p.id}`} name="reason" defaultValue="">
              <option value="">Not needed for &quot;Stayed&quot;</option>
              {OUTCOME_REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASON_LABELS[r]}
                </option>
              ))}
            </select>
            <p>
              <button type="submit">Save outcome</button>
            </p>
          </ActionForm>
        </details>
      )}
      {canRecord && (
        <details>
          <summary>Correct the start date</summary>
          <ActionForm
            action={correctStartDateAction.bind(null, p.id)}
            label={`Correct the start date for ${p.candidateRef}`}
          >
            <p>
              The correction is kept as a new record; the original stays in the history. The {p.rebateWindowDays}-day
              window moves with the start date, and any checkpoint whose date moves is asked about again on its new
              date.
            </p>
            <label htmlFor={`start-${p.id}`}>Correct start date</label>
            <input id={`start-${p.id}`} name="startDate" type="date" required defaultValue={p.startDate} />{" "}
            <button type="submit">Save correction</button>
          </ActionForm>
        </details>
      )}
    </section>
  );
}
