import Link from "next/link";
import { notFound } from "next/navigation";
import { ReportBanner } from "@/components/report-banner";
import { db } from "@/db/client";
import { AppError } from "@/lib/errors";
import { getRoleReport } from "@/lib/reports";
import { requireUser } from "@/lib/session";
import { aiScoreText, formatDate, workScoreText } from "../../../report-format";

/**
 * An overview of every finished assessment for one role. Candidates are
 * listed in the order they finished, not ranked: the scores are prototype
 * rules and a person reads each report before deciding.
 */
export default async function RoleReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser("reports.view");
  const report = await getRoleReport(db(), user, id).catch((err) => {
    if (err instanceof AppError) notFound();
    throw err;
  });

  return (
    <main>
      <p className="no-print">
        <Link href={`/roles/${report.id}`}>Back to {report.title}</Link>
      </p>
      <ReportBanner />
      <h1>Report: {report.title}</h1>
      <p>Finished assessments, in the order candidates finished. This list is not a ranking.</p>
      {report.rows.length === 0 ? (
        <p>No finished assessments yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Candidate reference</th>
              <th scope="col">Task</th>
              <th scope="col">Finished (UTC)</th>
              <th scope="col">Work score</th>
              <th scope="col">AI collaboration</th>
              <th scope="col">Flags</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.sessionId}>
                <td>
                  <Link href={`/candidates/${r.sessionId}`}>
                    <code>{r.candidateRef}</code>
                  </Link>
                </td>
                <td>
                  {r.templateName}, v{r.templateVersion}
                </td>
                <td>{formatDate(r.endedAt)}</td>
                <td>{workScoreText(r.work)}</td>
                <td>{aiScoreText(r.ai)}</td>
                <td>
                  {!r.timingSignalsEnabled
                    ? "Timing signals off: assessed on work alone"
                    : r.flagsTotal === 0
                      ? "None"
                      : `${r.flagsTotal} worth a look (${r.flagsOpen} not reviewed yet)`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
