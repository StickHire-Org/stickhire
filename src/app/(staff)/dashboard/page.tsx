import { requireUser } from "@/lib/session";

const ROLE_LABELS = {
  agency_admin: "Agency admin",
  recruiter: "Recruiter",
  stickhire_staff: "StickHire staff",
} as const;

export default async function DashboardPage() {
  const user = await requireUser("dashboard.view");
  return (
    <main>
      <h1>Dashboard</h1>
      <p>
        Signed in as {user.email} ({ROLE_LABELS[user.role]}).
      </p>
      <p>Assessments and candidates arrive in Phase 2.</p>
    </main>
  );
}
