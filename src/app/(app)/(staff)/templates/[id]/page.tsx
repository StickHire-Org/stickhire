import Link from "next/link";
import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { AppError } from "@/lib/errors";
import { requireUser } from "@/lib/session";
import { LANGUAGE_CONFIG } from "@/lib/sandbox/languages";
import { addTemplateVersion, getTemplate } from "@/lib/task-templates";
import { runAction } from "../../run-action";
import { readTemplateFields, TemplateFields } from "../template-fields";

async function saveVersion(templateId: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  "use server";
  const actor = await requireUser("templates.manage");
  return runAction(async () => {
    await addTemplateVersion(db(), actor, templateId, readTemplateFields(formData));
    revalidatePath(`/templates/${templateId}`);
  });
}

export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser("templates.manage");
  const template = await getTemplate(db(), user, id).catch((err) => {
    if (err instanceof AppError) notFound();
    throw err;
  });
  const [latest] = template.versions;

  return (
    <main>
      <p>
        <Link href="/templates">All task templates</Link>
      </p>
      <h1>{template.name}</h1>

      {template.versions.map((v) => (
        <section key={v.id} aria-labelledby={`v-${v.id}`}>
          <h2 id={`v-${v.id}`}>
            Version {v.version}
            {v === latest ? " (latest)" : ""}
          </h2>
          <p>
            {LANGUAGE_CONFIG[v.language].label}. {v.timeLimitMinutes} minutes. AI assistant{" "}
            {v.assistantEnabled ? "available" : "not available"}.
          </p>
          <div className="instructions">{v.instructions}</div>
          {(
            [
              ["Starter code", v.starterCode],
              ["Starter tests", v.starterTests],
              ["Hidden tests", v.hiddenTests],
            ] as const
          ).map(([label, body]) => (
            <details key={label}>
              <summary>{label}</summary>
              <pre className="output">{body || "(empty)"}</pre>
            </details>
          ))}
          <table>
            <caption className="visually-hidden">Rubric for version {v.version}</caption>
            <thead>
              <tr>
                <th scope="col">Criterion</th>
                <th scope="col">What it looks for</th>
                <th scope="col">Weight</th>
                <th scope="col">Marked by</th>
              </tr>
            </thead>
            <tbody>
              {v.rubric.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td>{c.description}</td>
                  <td>{c.weight}</td>
                  <td>{c.scoredBy === "hidden_tests" ? "Hidden tests" : "Recruiter (0 to 4)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      {latest && (
        <>
          <h2>Edit</h2>
          <p>
            Saving creates version {latest.version + 1}. Earlier versions do not change, so candidates already assessed keep
            the task they took. Existing assessments keep their version; add a new assessment to use this one.
          </p>
          <ActionForm action={saveVersion.bind(null, template.id)} label="Save a new version">
            <TemplateFields defaults={latest} />
            <p>
              <button type="submit">Save as version {latest.version + 1}</button>
            </p>
          </ActionForm>
        </>
      )}
    </main>
  );
}
