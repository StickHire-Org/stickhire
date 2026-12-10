import { OUTCOME_RESULTS } from "@/db/schema";
import { ONLY_HIRED_NOTE, RESULT_DEFINITIONS, RESULT_LABELS } from "@/lib/outcome-wording";

/** What each answer means, shown wherever outcomes are recorded. */
export function OutcomeDefinitions() {
  return (
    <>
      <h2>What the answers mean</h2>
      <dl>
        {OUTCOME_RESULTS.map((r) => (
          <div key={r}>
            <dt>{RESULT_LABELS[r]}</dt>
            <dd>{RESULT_DEFINITIONS[r]}</dd>
          </div>
        ))}
      </dl>
      <p role="note">{ONLY_HIRED_NOTE}</p>
    </>
  );
}
