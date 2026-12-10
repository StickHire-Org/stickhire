import { db } from "@/db/client";
import { listAudit } from "@/lib/audit-view";
import { formatDateTime } from "@/lib/london";
import { requireUser } from "@/lib/session";

export default async function AuditPage() {
  const user = await requireUser("audit.view");
  const rows = await listAudit(db(), user);

  return (
    <main>
      <h1>Audit log</h1>
      <p>The latest 200 entries for your agency. Entries cannot be edited or deleted.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Who</th>
            <th scope="col">Action</th>
            <th scope="col">Target</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{formatDateTime(r.occurredAt)}</td>
              <td>{r.actorEmail ?? r.actorRole}</td>
              <td>{r.action}</td>
              <td>{r.targetType ? `${r.targetType} ${r.targetId ?? ""}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
