import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ActionForm } from "@/components/action-form";
import { db } from "@/db/client";
import { viewCandidateLink } from "@/lib/candidate-links";
import { buildNotice, NOTICE_VERSION } from "@/lib/candidate-notice";
import { startAction } from "./actions";
import { resumeCookieName } from "./resume-cookie";

export const metadata: Metadata = { title: "Your assessment", robots: { index: false, follow: false } };

const STOPPED: Record<string, { heading: string; body: string }> = {
  invalid: { heading: "Link not recognised", body: "Check that you copied the whole link from your email." },
  revoked: { heading: "Link withdrawn", body: "The agency has withdrawn this link. Please contact them for a new one." },
  expired: { heading: "Link expired", body: "This link has expired. Please contact the agency that sent it." },
  closed: { heading: "Assessment closed", body: "This assessment is no longer open. Please contact the agency that sent it." },
  unavailable: { heading: "Not available yet", body: "This assessment is not ready. Please contact the agency that sent it." },
  already_started: {
    heading: "Already started",
    body: "This assessment was started in another browser or device. If that was you and you cannot get back to it, contact the agency that sent the link and ask for a new one.",
  },
  completed: { heading: "Assessment finished", body: "You have finished this assessment. Thank you." },
};

export default async function CandidatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const resumeSecret = (await cookies()).get(resumeCookieName(token))?.value ?? null;
  const view = await viewCandidateLink(db(), token, resumeSecret);

  if (view.state === "ready") {
    const sections = buildNotice(view.notice);
    return (
      <main className="notice">
        <h1>Before you start: how your data is used</h1>
        <p className="draft" role="note">
          Draft notice for the prototype. The wording is still to be confirmed by a data protection specialist.
        </p>
        {sections.map((s) => (
          <section key={s.heading}>
            <h2>{s.heading}</h2>
            {s.paragraphs.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </section>
        ))}
        <ActionForm action={startAction.bind(null, token)} label="Start the assessment">
          <input type="hidden" name="noticeVersion" value={NOTICE_VERSION} />
          {view.timingSignalsPreset ? (
            <label className="check">
              <input type="checkbox" name="timingSignalsOff" />
              Switch timing signals off for my assessment
            </label>
          ) : (
            <p>Timing signals are switched off for your assessment, as arranged with the agency.</p>
          )}
          <label className="check">
            <input type="checkbox" name="acknowledged" required />
            I have read this notice
          </label>
          <p>
            <button type="submit">Start the assessment</button>
          </p>
          <p>The timer starts when you press the button. You can refresh the page in this browser without losing your place.</p>
        </ActionForm>
      </main>
    );
  }

  if (view.state === "in_progress") {
    const t = view.task;
    return (
      <main>
        <h1>Your assessment: {t.roleTitle}</h1>
        <p>
          Started {t.startedAt.toUTCString()}. Time allowed: {t.timeLimitMinutes} minutes.
          {t.assistantEnabled ? " An AI assistant is available." : ""}
          {t.timingSignalsEnabled ? "" : " Timing signals are switched off."}
        </p>
        <h2>Task</h2>
        <div className="instructions">{t.instructions}</div>
        <p className="draft" role="note">
          The workspace (editor, assistant and submission) is built in the next phase of the prototype.
        </p>
      </main>
    );
  }

  const stopped = STOPPED[view.state] ?? STOPPED.invalid!;
  return (
    <main>
      <h1>{stopped.heading}</h1>
      <p>{stopped.body}</p>
    </main>
  );
}
