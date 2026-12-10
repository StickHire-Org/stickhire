import type { Metadata } from "next";
import { TooManyRequests } from "@/components/too-many";
import { db } from "@/db/client";
import { OUTCOME_REASONS, OUTCOME_RESULTS } from "@/db/schema";
import { formatDay } from "@/lib/london";
import { REASON_LABELS, RESULT_DEFINITIONS, RESULT_LABELS } from "@/lib/outcome-wording";
import { viewOutcomeLink } from "@/lib/outcomes";
import { allowRequest } from "@/lib/request-limits";
import { answerAction } from "./actions";
import { AnswerForm } from "./answer-form";

// The token is in the address: never send it on to another site.
export const metadata: Metadata = { title: "Placement outcome: StickHire", referrer: "no-referrer" };

/**
 * The page an outcome email links to. No sign-in: the link is the key.
 * Opening it (a GET, which email scanners also do) only shows the
 * question; nothing is recorded until a person presses a button.
 */
export default async function OutcomeLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!(await allowRequest("outcomeLinkIp"))) return <TooManyRequests />;
  const view = await viewOutcomeLink(db(), token);

  if (!view) {
    return (
      <main>
        <h1>Placement outcome</h1>
        <p>This link is not valid. Sign in to StickHire to record the outcome.</p>
      </main>
    );
  }

  return (
    <main>
      <h1>Did the placement last?</h1>
      <dl>
        <dt>Role</dt>
        <dd>{view.roleTitle}</dd>
        <dt>Candidate reference</dt>
        <dd>
          <code>{view.candidateRef}</code>
        </dd>
        <dt>Start date</dt>
        <dd>{formatDay(view.startDate)}</dd>
        <dt>Checkpoint</dt>
        <dd>
          {view.checkpointLabel} ({formatDay(view.dueDate)})
        </dd>
      </dl>

      {view.status === "answered" ? (
        <p className="status">An outcome is already recorded for this checkpoint. To change it, sign in to StickHire.</p>
      ) : view.status === "expired" ? (
        <p className="status">This link has expired. Sign in to StickHire to record the outcome.</p>
      ) : (
        <>
          <h2>What the answers mean</h2>
          <dl>
            {OUTCOME_RESULTS.map((r) => (
              <div key={r}>
                <dt>{RESULT_LABELS[r]}</dt>
                <dd>{RESULT_DEFINITIONS[r]}</dd>
              </div>
            ))}
          </dl>
          <AnswerForm
            action={answerAction.bind(null, token)}
            results={OUTCOME_RESULTS.map((r) => ({ value: r, label: RESULT_LABELS[r] }))}
            reasons={OUTCOME_REASONS.map((r) => ({ value: r, label: REASON_LABELS[r] }))}
          />
          <p>The outcome does not change the candidate&apos;s scores. You can answer once with this link.</p>
        </>
      )}
    </main>
  );
}
