import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { createJobRole, listJobRoles } from "@/lib/job-roles";
import { formatDay, londonToday } from "@/lib/london";
import { requireUser } from "@/lib/session";
import { runAction } from "../run-action";

async function createRole(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  "use server";
  const actor = await requireUser("roles.manage");
  let id: string | undefined;
  const result = await runAction(async () => {
    id = (await createJobRole(db(), actor, { title: formData.get("title"), description: formData.get("description") || undefined })).id;
  });
  if (id) redirect(`/roles/${id}`);
  return result;
}

export default async function RolesPage() {
  const user = await requireUser("roles.manage");
  const roles = await listJobRoles(db(), user);
  return (
    <main>
      <h1>Roles</h1>
      <h2>Add a role</h2>
      <ActionForm action={createRole} label="Add a role">
        <label htmlFor="role-title">Job title</label>
        <input id="role-title" name="title" required maxLength={200} />
        <label htmlFor="role-description">Description (optional)</label>
        <textarea id="role-description" name="description" maxLength={5000} />
        <p>
          <button type="submit">Add role</button>
        </p>
      </ActionForm>

      <h2>Your roles</h2>
      {roles.length === 0 ? (
        <p>No roles yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/roles/${r.id}`}>{r.title}</Link>
                </td>
                <td>{r.archived ? "Archived" : "Open"}</td>
                <td>{formatDay(londonToday(r.createdAt))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
