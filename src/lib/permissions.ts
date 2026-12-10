import type { UserRole } from "@/db/schema";

/**
 * What each role may do. One table, checked on the server for every page
 * and action, so the rules are in one place and easy to review.
 *
 * - agency_admin: manages the agency's team and can read its audit log,
 *   and can do everything a recruiter can.
 * - recruiter: works with candidates, reads their reports, marks the
 *   rubric criteria a person marks, and reviews integrity flags. Marks and
 *   flag decisions are recorded under the recruiter's own user ID.
 * - stickhire_staff: StickHire employees. No default access to any
 *   agency's data. The exceptions hold no candidate data: "reports given"
 *   (how many outcome emails each agency answered, as counts), the pooled
 *   report (counts per score band, only above the thresholds), the
 *   pooling settings, and the list of erasure requests (IDs and dates).
 *
 * Erasure requests are raised by agency admins only: the agency is the
 * controller and decides on a candidate's request.
 *
 * Candidates are not a user role. They reach one assessment through a
 * single-use link (see src/lib/candidate-links.ts).
 */
export const PERMISSIONS = {
  "dashboard.view": ["agency_admin", "recruiter"],
  "team.view": ["agency_admin"],
  "team.manage": ["agency_admin"],
  "audit.view": ["agency_admin"],
  "settings.manage": ["agency_admin"],
  "roles.manage": ["agency_admin", "recruiter"],
  "templates.manage": ["agency_admin", "recruiter"],
  "candidates.invite": ["agency_admin", "recruiter"],
  "flags.review": ["agency_admin", "recruiter"],
  "reports.view": ["agency_admin", "recruiter"],
  "work.mark": ["agency_admin", "recruiter"],
  "outcomes.record": ["agency_admin", "recruiter"],
  "outcomes.reports_given_all": ["stickhire_staff"],
  "erasure.request": ["agency_admin"],
  "erasure.overview": ["stickhire_staff"],
  "pooling.report": ["stickhire_staff"],
  "pooling.manage": ["stickhire_staff"],
} as const satisfies Record<string, readonly UserRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: UserRole, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly UserRole[]).includes(role);
}
