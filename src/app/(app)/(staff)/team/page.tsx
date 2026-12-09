import { ActionForm } from "@/components/action-form";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { listTeam } from "@/lib/team";
import { changeRoleAction, inviteAction, setActiveAction } from "./actions";

export default async function TeamPage() {
  const user = await requireUser("team.view");
  const team = await listTeam(db(), user);

  return (
    <main>
      <h1>Team</h1>

      <h2>Add a team member</h2>
      <p>They can sign in straight away from the sign-in page using this email address.</p>
      <ActionForm action={inviteAction} label="Add a team member">
        <label htmlFor="invite-email">Email address</label>
        <input id="invite-email" name="email" type="email" required />
        <label htmlFor="invite-name">Name (optional)</label>
        <input id="invite-name" name="name" type="text" maxLength={200} />
        <label htmlFor="invite-role">Role</label>
        <select id="invite-role" name="role" defaultValue="recruiter">
          <option value="recruiter">Recruiter</option>
          <option value="agency_admin">Agency admin</option>
        </select>
        <p>
          <button type="submit">Add</button>
        </p>
      </ActionForm>

      <h2>Members</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Email</th>
            <th scope="col">Name</th>
            <th scope="col">Role</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {team.map((m) => (
            <tr key={m.id}>
              <td>{m.email}</td>
              <td>{m.name ?? ""}</td>
              <td>
                {m.id === user.id ? (
                  m.role === "agency_admin" ? "Agency admin (you)" : "Recruiter (you)"
                ) : (
                  <ActionForm action={changeRoleAction} className="inline" label={`Role for ${m.email}`}>
                    <input type="hidden" name="userId" value={m.id} />
                    <select name="role" defaultValue={m.role} aria-label={`Role for ${m.email}`}>
                      <option value="recruiter">Recruiter</option>
                      <option value="agency_admin">Agency admin</option>
                    </select>
                    <button type="submit" className="secondary">
                      Save
                    </button>
                  </ActionForm>
                )}
              </td>
              <td>
                {m.active ? "Active" : "Deactivated"}
                {m.id !== user.id && (
                  <ActionForm action={setActiveAction} label={`Change status for ${m.email}`}>
                    <input type="hidden" name="userId" value={m.id} />
                    <input type="hidden" name="active" value={m.active ? "false" : "true"} />
                    <button type="submit" className="secondary">
                      {m.active ? "Deactivate" : "Reactivate"}
                    </button>
                  </ActionForm>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
