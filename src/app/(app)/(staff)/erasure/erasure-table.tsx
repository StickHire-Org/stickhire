/** Erasure requests as IDs, dates and results. Shared by the agency and staff pages. */
export interface ErasureRow {
  id: string;
  requested: string;
  dueBy: string;
  erased: string | null;
  result: string | null;
}

const RESULT_LABELS: Record<string, string> = {
  erased: "Erased",
  nothing_found: "Nothing found to erase",
};

export function ErasureTable({ rows }: { rows: ErasureRow[] }) {
  if (rows.length === 0) return <p>No erasure requests yet.</p>;
  return (
    <table data-testid="erasure-requests">
      <thead>
        <tr>
          <th scope="col">Request ID</th>
          <th scope="col">Requested</th>
          <th scope="col">Due by</th>
          <th scope="col">Carried out</th>
          <th scope="col">Result</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>
              <code>{r.id}</code>
            </td>
            <td>{r.requested}</td>
            <td>{r.dueBy}</td>
            <td>{r.erased ?? "Waiting"}</td>
            <td>{r.result ? (RESULT_LABELS[r.result] ?? r.result) : "Waiting"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
