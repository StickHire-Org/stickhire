import Link from "next/link";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { listTemplates } from "@/lib/task-templates";

export default async function TemplatesPage() {
  const user = await requireUser("templates.manage");
  const templates = await listTemplates(db(), user);
  return (
    <main>
      <h1>Task templates</h1>
      <p>
        <Link href="/templates/new">New task template</Link>
      </p>
      {templates.length === 0 ? (
        <p>No templates yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Latest version</th>
            </tr>
          </thead>
          <tbody>
            {templates.map((t) => (
              <tr key={t.id}>
                <td>
                  <Link href={`/templates/${t.id}`}>{t.name}</Link>
                </td>
                <td>{t.latestVersion}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
