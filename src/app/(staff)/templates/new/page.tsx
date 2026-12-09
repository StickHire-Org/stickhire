import { redirect } from "next/navigation";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { createTemplate } from "@/lib/task-templates";
import { runAction } from "../../run-action";
import { readTemplateFields, TemplateFields } from "../template-fields";

async function create(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  "use server";
  const actor = await requireUser("templates.manage");
  let id: string | undefined;
  const result = await runAction(async () => {
    id = (await createTemplate(db(), actor, { name: formData.get("name"), ...readTemplateFields(formData) })).templateId;
  });
  if (id) redirect(`/templates/${id}`);
  return result;
}

export default async function NewTemplatePage() {
  await requireUser("templates.manage");
  return (
    <main>
      <h1>New task template</h1>
      <p>Language, starter code and tests are added when the workspace is built (Phase 3).</p>
      <ActionForm action={create} label="New task template">
        <label htmlFor="name">Template name</label>
        <input id="name" name="name" required maxLength={200} />
        <TemplateFields />
        <p>
          <button type="submit">Create template</button>
        </p>
      </ActionForm>
    </main>
  );
}
