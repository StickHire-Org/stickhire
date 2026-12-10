import Link from "next/link";
import { ReportBanner } from "@/components/report-banner";
import { db } from "@/db/client";
import { listReviewQueue } from "@/lib/reports";
import { DECISION_LABELS, FLAG_TITLES } from "@/lib/scoring/flags";
import { requireUser } from "@/lib/session";
import { formatDate } from "../report-format";

/** Every integrity flag in the agency, those still waiting for a person first. */
export default async function ReviewQueuePage() {
  const user = await requireUser("flags.review");
  const items = await listReviewQueue(db(), user);
  const waiting = items.filter((i) => i.decision === null).length;

  return (
    <main>
      <ReportBanner />
      <h1>Flags to review</h1>
      <p>
        A flag means a rule found something worth a look. It does not change any score and is not a finding about the
        candidate. Open the candidate report to see the numbers, the possible innocent causes, and to record your decision.
      </p>
      <p className="status">{waiting === 0 ? "Nothing waiting for review." : `${waiting} waiting for review.`}</p>
      {items.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Candidate reference</th>
              <th scope="col">Role</th>
              <th scope="col">Flag</th>
              <th scope="col">Raised (UTC)</th>
              <th scope="col">Decision</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.flagId}>
                <td>
                  <Link href={`/candidates/${i.sessionId}`}>
                    <code>{i.candidateRef}</code>
                  </Link>
                </td>
                <td>{i.roleTitle}</td>
                <td>{FLAG_TITLES[i.rule]}</td>
                <td>{formatDate(i.createdAt)}</td>
                <td>{i.decision ? DECISION_LABELS[i.decision] : "Not reviewed yet"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
