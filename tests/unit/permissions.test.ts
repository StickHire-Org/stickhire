import { describe, expect, it } from "vitest";
import { can, PERMISSIONS } from "@/lib/permissions";

describe("permissions", () => {
  it("lets agency admins manage the team and read the audit log", () => {
    expect(can("agency_admin", "team.manage")).toBe(true);
    expect(can("agency_admin", "audit.view")).toBe(true);
  });

  it("lets recruiters review flags and invite candidates, but not manage the team or read the audit log", () => {
    expect(can("recruiter", "flags.review")).toBe(true);
    expect(can("recruiter", "candidates.invite")).toBe(true);
    expect(can("recruiter", "team.view")).toBe(false);
    expect(can("recruiter", "team.manage")).toBe(false);
    expect(can("recruiter", "audit.view")).toBe(false);
  });

  it("lets agency staff read reports and mark work", () => {
    for (const role of ["agency_admin", "recruiter"] as const) {
      expect(can(role, "reports.view")).toBe(true);
      expect(can(role, "work.mark")).toBe(true);
    }
  });

  it("gives StickHire staff no default access to agency features, only the counts-only 'reports given' view", () => {
    for (const permission of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) {
      expect(can("stickhire_staff", permission)).toBe(permission === "outcomes.reports_given_all");
    }
    expect(can("agency_admin", "outcomes.reports_given_all")).toBe(false);
    expect(can("recruiter", "outcomes.record")).toBe(true);
  });
});
