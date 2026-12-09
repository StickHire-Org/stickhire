import type { RubricCriterion } from "@/db/schema";

const RUBRIC_ROWS = 6;

/** The fields shared by "new template" and "edit (new version)". */
export function TemplateFields({
  defaults,
}: {
  defaults?: { instructions: string; timeLimitMinutes: number; assistantEnabled: boolean; rubric: RubricCriterion[] };
}) {
  const rubric = defaults?.rubric ?? [];
  return (
    <>
      <label htmlFor="instructions">Instructions shown to the candidate</label>
      <textarea id="instructions" name="instructions" required maxLength={20000} defaultValue={defaults?.instructions} />
      <label htmlFor="timeLimitMinutes">Time limit (minutes)</label>
      <input
        id="timeLimitMinutes"
        name="timeLimitMinutes"
        type="number"
        min={5}
        max={240}
        required
        defaultValue={defaults?.timeLimitMinutes ?? 30}
      />
      <label className="check">
        <input type="checkbox" name="assistantEnabled" defaultChecked={defaults?.assistantEnabled ?? true} />
        AI assistant available during the task
      </label>
      <fieldset>
        <legend>Rubric: criteria and weights (weights add up to 100)</legend>
        <div className="rubric-row" aria-hidden="true">
          <strong>Criterion</strong>
          <strong>What it looks for</strong>
          <strong>Weight</strong>
        </div>
        {Array.from({ length: RUBRIC_ROWS }, (_, i) => (
          <div className="rubric-row" key={i}>
            <input name={`rubric.${i}.name`} aria-label={`Criterion ${i + 1} name`} maxLength={100} defaultValue={rubric[i]?.name} />
            <input
              name={`rubric.${i}.description`}
              aria-label={`Criterion ${i + 1} description`}
              maxLength={500}
              defaultValue={rubric[i]?.description}
            />
            <input
              name={`rubric.${i}.weight`}
              aria-label={`Criterion ${i + 1} weight`}
              type="number"
              min={1}
              max={100}
              defaultValue={rubric[i]?.weight}
            />
          </div>
        ))}
        <p>Leave unused rows empty.</p>
      </fieldset>
    </>
  );
}

/** Reads the template fields from a submitted form. Empty rubric rows are skipped. */
export function readTemplateFields(formData: FormData) {
  const rubric = [];
  for (let i = 0; i < RUBRIC_ROWS; i++) {
    const name = String(formData.get(`rubric.${i}.name`) ?? "").trim();
    const description = String(formData.get(`rubric.${i}.description`) ?? "");
    const weight = String(formData.get(`rubric.${i}.weight`) ?? "").trim();
    if (!name && !weight && !description.trim()) continue;
    rubric.push({ name, description, weight });
  }
  return {
    instructions: formData.get("instructions"),
    timeLimitMinutes: formData.get("timeLimitMinutes"),
    assistantEnabled: formData.get("assistantEnabled") === "on",
    rubric,
  };
}
