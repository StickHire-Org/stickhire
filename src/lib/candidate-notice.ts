/**
 * The notice a candidate reads before an assessment starts.
 *
 * Source: docs/Compliance and Data Protection Framework.docx, "Contracts and
 * notices": who is responsible, what is captured, why, who sees it, how
 * long it is kept, how to ask for a human review or an adjustment, and how
 * to complain. Plus the pooled calibration use, which the framework says
 * the notice must explain.
 *
 * The lawful basis for the assessment is expected to be the agency's
 * legitimate interests, not consent (the framework explains why), so the
 * candidate confirms they have read the notice rather than "consenting".
 *
 * DRAFT: the wording must be confirmed by a data protection specialist
 * before any real candidate sees it. Change NOTICE_VERSION whenever the
 * wording changes; each session records the version that was shown.
 */

// draft-2 (Phase 5): placement records, their retention, and who decides.
export const NOTICE_VERSION = "2026-12-10-draft-2";

/** How long placement and outcome records are kept after the rebate window ends (ADR 009). */
export const PLACEMENT_RETENTION_MONTHS = 12;

/** Not yet chosen: see the architecture document. Shown as-is in the draft. */
const ASSISTANT_PROVIDER = "[AI assistant provider to be confirmed]";

/** From the compliance framework's retention table. */
export const RAW_TELEMETRY_RETENTION_DAYS = 90;

export interface NoticeFacts {
  agencyName: string;
  privacyContactEmail: string;
  workRetentionDays: number;
  roleTitle: string;
  timeLimitMinutes: number;
  assistantEnabled: boolean;
}

export interface NoticeSection {
  heading: string;
  paragraphs: string[];
}

export function buildNotice(f: NoticeFacts): NoticeSection[] {
  return [
    {
      heading: "Who is responsible for your data",
      paragraphs: [
        `${f.agencyName} is asking you to take this assessment for the role of ${f.roleTitle}. ${f.agencyName} decides how your results are used and is responsible for your data (the "controller").`,
        `StickHire runs the assessment for ${f.agencyName} and processes your data on its instructions (the "processor").`,
      ],
    },
    {
      heading: "What happens in the assessment",
      paragraphs: [
        `You will work on a technical task for up to ${f.timeLimitMinutes} minutes.`,
        f.assistantEnabled
          ? `An AI assistant is available, as it would be at work. Using it is allowed. The assistant is provided by ${ASSISTANT_PROVIDER}, which must not use your prompts to train its models.`
          : "No AI assistant is available in this task.",
        "There is no webcam or microphone recording.",
      ],
    },
    {
      heading: "What we record and why",
      paragraphs: [
        "Your submitted work" + (f.assistantEnabled ? " and your conversation with the AI assistant" : "") + ". This is what is being assessed.",
        "Timing and volume signals from your browser: the kind of key pressed (letter, digit, symbol and so on) and how long keys are held and the gaps between them, the length of anything pasted, and when you switch away from the page. We never record which keys you press or what you type, except in the work you submit. These signals show the recruiter how the work was done. They are never used to identify or recognise you.",
        "A reference number that links your results to the agency's record of you. StickHire does not hold your name or email address.",
      ],
    },
    {
      heading: "How your results are used",
      paragraphs: [
        `A recruiter at ${f.agencyName} reviews your work, a score and any integrity flags. Flags are shown with their reasons, can be dismissed by the recruiter, and never lower your score or reject you automatically. Every decision about you is made by a person.`,
        `${f.agencyName} decides who to hire, not StickHire.`,
        // "In a form that does not show your name", not "anonymised": the
        // records still carry the reference number, so they can be linked
        // back to the agency's record of you.
        `If you are hired, the agency records your start date and, at the end of its rebate window (and possibly after 30 days), whether you are still in the role. If you have left, it also records a reason chosen from a short list, such as "left for another offer". These records are kept for ${PLACEMENT_RETENTION_MONTHS} months after the rebate window ends. StickHire uses them, in a form that does not show your name, to check how well scores line up with outcomes across agencies.`,
      ],
    },
    {
      heading: "How long we keep it",
      paragraphs: [
        `Timing and volume signals: deleted ${RAW_TELEMETRY_RETENTION_DAYS} days after the assessment ends.`,
        `Your submitted work${f.assistantEnabled ? " and assistant conversation" : ""}: deleted ${f.workRetentionDays} days after the assessment ends.`,
        "Scores and summaries: kept with the agency's record and deleted with it.",
        `Your placement record (start date, whether you stayed, and any reason): deleted ${PLACEMENT_RETENTION_MONTHS} months after the rebate window ends.`,
      ],
    },
    {
      heading: "Your choices and rights",
      paragraphs: [
        "If you use assistive technology, or your typing differs for a health reason or any other reason, you can switch timing signals off below. You do not need to give a reason. The recruiter will then assess your work alone.",
        `To ask for a person to review an outcome, to challenge it, to ask for another adjustment, or to see, correct or delete your data, contact ${f.agencyName} at ${f.privacyContactEmail}.`,
        "You can complain to the Information Commissioner's Office (ico.org.uk) if you are unhappy with how your data is handled.",
      ],
    },
  ];
}
