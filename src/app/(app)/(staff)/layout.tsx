import Link from "next/link";
import { signOut } from "@/auth";
import { can } from "@/lib/permissions";
import { requireUser } from "@/lib/session";

async function signOutAction() {
  "use server";
  await signOut({ redirectTo: "/signin" });
}

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return (
    <>
      <header className="site">
        <span className="brand">StickHire</span>
        <nav aria-label="Main" className="inline">
          <Link href="/dashboard">Dashboard</Link>
          {can(user.role, "roles.manage") && <Link href="/roles">Roles</Link>}
          {can(user.role, "templates.manage") && <Link href="/templates">Task templates</Link>}
          {can(user.role, "flags.review") && <Link href="/review">Flags to review</Link>}
          {can(user.role, "outcomes.record") && <Link href="/outcomes">Outcomes</Link>}
          {can(user.role, "outcomes.reports_given_all") && <Link href="/reports-given">Reports given</Link>}
          {can(user.role, "pooling.report") && <Link href="/pooling">Pooled report</Link>}
          {can(user.role, "erasure.overview") && <Link href="/erasure-requests">Erasure requests</Link>}
          {can(user.role, "team.view") && <Link href="/team">Team</Link>}
          {can(user.role, "settings.manage") && <Link href="/settings">Settings</Link>}
          {can(user.role, "erasure.request") && <Link href="/erasure">Erasure</Link>}
          {can(user.role, "audit.view") && <Link href="/audit">Audit log</Link>}
        </nav>
        <form action={signOutAction}>
          <button type="submit" className="secondary">
            Sign out
          </button>
        </form>
      </header>
      {children}
    </>
  );
}
