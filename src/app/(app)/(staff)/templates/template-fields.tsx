import { LANGUAGES, type Language, type RubricCriterion } from "@/db/schema";
import { LANGUAGE_CONFIG } from "@/lib/sandbox/languages";

const RUBRIC_ROWS = 6;

/** The fields shared by "new template" and "edit (new version)". */
export function TemplateFields({
  defaults,
}: {
  defaults?: {
    instructions: string;
    timeLimitMinutes: number;
    assistantEnabled: boolean;
    rubric: RubricCriterion[];
    language: Language;
    starterCode: string;
    starterTests: string;
    hiddenTests: string;
  };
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
      <label htmlFor="language">Language</label>
      <select id="language" name="language" defaultValue={defaults?.language ?? "python"}>
        {LANGUAGES.map((l) => (
          <option key={l} value={l}>
            {LANGUAGE_CONFIG[l].label}
          </option>
        ))}
      </select>
      <p id="files-help">
        Python: the candidate edits <code>solution.py</code> and <code>test_solution.py</code> (unittest); hidden tests run as{" "}
        <code>test_hidden.py</code>. JavaScript: <code>solution.js</code> and <code>solution.test.js</code> (node:test); hidden
        tests run as <code>hidden.test.js</code>.
      </p>
      <label htmlFor="starterCode">Starter code (the candidate sees and edits this)</label>
      <textarea id="starterCode" name="starterCode" className="code" maxLength={50000} defaultValue={defaults?.starterCode} aria-describedby="files-help" />
      <label htmlFor="starterTests">Starter tests (the candidate sees, edits and runs these)</label>
      <textarea id="starterTests" name="starterTests" className="code" maxLength={50000} defaultValue={defaults?.starterTests} />
      <label htmlFor="hiddenTests">Hidden tests (run only on submission, never shown to the candidate)</label>
      <textarea id="hiddenTests" name="hiddenTests" className="code" maxLength={50000} defaultValue={defaults?.hiddenTests} />
      <fieldset>
        <legend>Rubric: criteria and weights (weights add up to 100)</legend>
        <p id="scored-by-help">
          Each criterion is marked either by the hidden tests (the share that pass) or by a recruiter on a 0 to 4 scale. The
          work score stays incomplete until a recruiter has marked their criteria.
        </p>
        <div className="rubric-row" aria-hidden="true">
          <strong>Criterion</strong>
          <strong>What it looks for</strong>
          <strong>Weight</strong>
          <strong>Marked by</strong>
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
            <select
              name={`rubric.${i}.scoredBy`}
              aria-label={`Criterion ${i + 1} marked by`}
              aria-describedby="scored-by-help"
              defaultValue={rubric[i]?.scoredBy ?? "recruiter"}
            >
              <option value="recruiter">Recruiter (0 to 4)</option>
              <option value="hidden_tests">Hidden tests</option>
            </select>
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
    const scoredBy = String(formData.get(`rubric.${i}.scoredBy`) ?? "recruiter");
    if (!name && !weight && !description.trim()) continue;
    rubric.push({ name, description, weight, scoredBy });
  }
  return {
    instructions: formData.get("instructions"),
    timeLimitMinutes: formData.get("timeLimitMinutes"),
    assistantEnabled: formData.get("assistantEnabled") === "on",
    rubric,
    language: formData.get("language"),
    starterCode: formData.get("starterCode") ?? "",
    starterTests: formData.get("starterTests") ?? "",
    hiddenTests: formData.get("hiddenTests") ?? "",
  };
}
