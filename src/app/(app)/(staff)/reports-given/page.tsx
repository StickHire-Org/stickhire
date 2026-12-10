import { db } from "@/db/client";
import { reportsGivenByAgency } from "@/lib/outcomes";
import { requireUser } from "@/lib/session";

/**
 * For StickHire staff: how many outcome emails each agency has answered.
 * Counts only, no candidate or placement data. Agencies that skip
 * reporting failures would make calibration look better than it is, so
 * this is watched before any outcome data is used.
 */
export default async function ReportsGivenPage() {
  const user = await requireUser("outcomes.reports_given_all");
  const rows = await reportsGivenByAgency(db(), user);
  return (
    <main>
      <h1>Outcome reports given, by agency</h1>
      <p>Of the outcome checkpoints each agency was emailed about, how many have an answer. Counts only.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">Agency</th>
            <th scope="col">Requested</th>
            <th scope="col">Given</th>
            <th scope="col">Reports given</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.agencyId}>
              <td>{r.agencyName}</td>
              <td>{r.requested}</td>
              <td>{r.given}</td>
              <td>{r.requested === 0 ? "None requested yet" : `${Math.round((r.given / r.requested) * 100)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
