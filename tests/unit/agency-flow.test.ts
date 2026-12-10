import { describe, expect, it } from "vitest";
import { versionInput } from "@/lib/task-templates";
import { buildNotice } from "@/lib/candidate-notice";
import { linkStatus } from "@/lib/job-roles";

const facts = {
  agencyName: "Synthetic Agency",
  privacyContactEmail: "privacy@agency.example",
  workRetentionDays: 60,
  assessmentRetentionMonths: 18,
  roleTitle: "Backend Engineer",
  timeLimitMinutes: 30,
  assistantEnabled: true,
};
const text = (f = facts) =>
  buildNotice(f)
    .flatMap((s) => [s.heading, ...s.paragraphs])
    .join("\n");

describe("candidate notice", () => {
  it("covers every point the compliance framework lists", () => {
    const headings = buildNotice(facts).map((s) => s.heading);
    expect(headings).toEqual([
      "Who is responsible for your data",
      "What happens in the assessment",
      "What we record and why",
      "How your results are used",
      "How long we keep it",
      "Your choices and rights",
    ]);
  });

  it("names the agency as controller, StickHire as processor, and the agency's contact", () => {
    const t = text();
    expect(t).toMatch(/Synthetic Agency .*controller/);
    expect(t).toMatch(/StickHire .*processor/);
    expect(t).toContain("privacy@agency.example");
  });

  it("covers placement records, says who decides, and never says anonymous", () => {
    const t = text();
    expect(t).toContain("decides who to hire, not StickHire");
    expect(t).toContain("records your start date");
    expect(t).toContain("deleted 12 months after the rebate window ends");
    expect(t).not.toMatch(/anonym|names and agency details removed/i);
  });

  it("explains pooled copies: bands only, pseudonymous, staff only, and that they cannot be found or erased", () => {
    const t = text();
    expect(t).toContain("pseudonymous");
    expect(t).toMatch(/band your scores fell in/);
    expect(t).toMatch(/no name, reference number or dates/);
    expect(t).toMatch(/Only StickHire staff see the results/);
    expect(t).toMatch(/cannot be found again or deleted/);
    expect(t).toMatch(/before the copy is made, no copy is made/);
  });

  it("states erasure within 30 days, what is erased, the audit log and backups", () => {
    const t = text();
    expect(t).toContain("deleted within 30 days");
    expect(t).toMatch(/assessment, work, timing signals, scores, flags, marks, placement and outcome records/);
    expect(t).toContain("deleted after 24 months");
    expect(t).toMatch(/backups for up to 35 days/);
    expect(t).toMatch(/If a backup is ever restored, any deletion made since that backup is carried out again/);
  });

  it("states the retention periods, including the agency's own setting", () => {
    expect(text()).toContain("deleted 90 days after the assessment ends");
    expect(text()).toContain("deleted 60 days after the assessment ends");
    expect(text()).toContain("deleted 18 months after the assessment ends");
  });

  it("says flags never reject automatically, and offers adjustments, human review and the ICO", () => {
    const t = text();
    expect(t).toMatch(/never lower your score or reject you automatically/);
    expect(t).toMatch(/switch timing signals off/);
    expect(t).toMatch(/person to review/);
    expect(t).toMatch(/Information Commissioner/);
  });

  it("does not mention an assistant conversation when the assistant is off", () => {
    const t = text({ ...facts, assistantEnabled: false });
    expect(t).toContain("No AI assistant is available");
    expect(t).not.toContain("assistant conversation");
  });
});

describe("link status", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const future = new Date("2026-06-02T12:00:00Z");
  const past = new Date("2026-05-31T12:00:00Z");

  it("puts revoked first, then completed, in progress, expired, not started", () => {
    expect(linkStatus({ revokedAt: past, startedAt: past, expiresAt: future }, past, now)).toBe("revoked");
    expect(linkStatus({ revokedAt: null, startedAt: past, expiresAt: past }, past, now)).toBe("completed");
    expect(linkStatus({ revokedAt: null, startedAt: past, expiresAt: past }, null, now)).toBe("in_progress");
    expect(linkStatus({ revokedAt: null, startedAt: null, expiresAt: past }, null, now)).toBe("expired");
    expect(linkStatus({ revokedAt: null, startedAt: null, expiresAt: future }, null, now)).toBe("not_started");
  });
});

describe("rubric markers", () => {
  const base = { instructions: "Synthetic task.", rubric: [{ name: "Correctness", weight: 100, scoredBy: "hidden_tests" }] };

  it("defaults a criterion to recruiter marking", () => {
    const v = versionInput.parse({ ...base, rubric: [{ name: "Clarity", weight: 100 }] });
    expect(v.rubric[0]!.scoredBy).toBe("recruiter");
  });

  it("needs hidden tests when a criterion is marked by them", () => {
    expect(versionInput.safeParse(base).success).toBe(false);
    expect(versionInput.safeParse({ ...base, hiddenTests: "test" }).success).toBe(true);
  });
});
