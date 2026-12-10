import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { db } from "@/db/client";
import { getAgencySettings } from "@/lib/agency-settings";
import { DEFAULT_LINK_TTL_HOURS } from "@/lib/candidate-links";
import { AppError } from "@/lib/errors";
import { getJobRole, type LinkStatus } from "@/lib/job-roles";
import { formatDateTime } from "@/lib/london";
import { can } from "@/lib/permissions";
import { requireUser } from "@/lib/session";
import { listTemplateChoices } from "@/lib/task-templates";
import {
  archiveRoleAction,
  closeAssessmentAction,
  createAssessmentAction,
  inviteAction,
  reissueAction,
  revokeAction,
} from "./actions";

const STATUS_LABELS: Record<LinkStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  completed: "Completed",
  expired: "Expired",
  revoked: "Revoked",
};

export default async function RolePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser("roles.manage");
  const role = await getJobRole(db(), user, id).catch((err) => {
    if (err instanceof AppError) notFound();
    throw err;
  });
  const [templates, settings] = await Promise.all([listTemplateChoices(db(), user), getAgencySettings(db(), user)]);
  const canInvite = can(user.role, "candidates.invite");
  const canReport = can(user.role, "reports.view");

  return (
    <main>
      <p>
        <Link href="/roles">All roles</Link>
      </p>
      <h1>{role.title}</h1>
      {role.description && <p className="instructions">{role.description}</p>}
      {role.archived && <p className="status">This role is archived.</p>}
      {canReport && (
        <p>
          <Link href={`/roles/${role.id}/report`}>Report: finished assessments for this role</Link>
        </p>
      )}

      {!role.archived && (
        <>
          <h2>Add an assessment</h2>
          {templates.length === 0 ? (
            <p>
              Create a <Link href="/templates/new">task template</Link> first.
            </p>
          ) : (
            <ActionForm action={createAssessmentAction} label="Add an assessment">
              <input type="hidden" name="jobRoleId" value={role.id} />
              <label htmlFor="templateVersionId">Task template (latest version)</label>
              <select id="templateVersionId" name="templateVersionId" required>
                {templates.map((t) => (
                  <option key={t.versionId} value={t.versionId}>
                    {t.name} (version {t.version})
                  </option>
                ))}
              </select>
              <p>
                <button type="submit">Add assessment</button>
              </p>
            </ActionForm>
          )}
        </>
      )}

      {canInvite && !settings.privacyContactEmail && (
        <p className="error" role="alert">
          Candidates cannot be invited until an agency admin sets the privacy contact in Settings.
        </p>
      )}

      {role.assessments.map((a) => (
        <section key={a.id} aria-labelledby={`assessment-${a.id}`}>
          <h2 id={`assessment-${a.id}`}>
            {a.templateName}, version {a.templateVersion} ({a.timeLimitMinutes} minutes){a.closed ? ": closed" : ""}
          </h2>

          {canInvite && !a.closed && (
            <ActionForm action={inviteAction} label={`Invite a candidate to ${a.templateName}`}>
              <input type="hidden" name="assessmentId" value={a.id} />
              <input type="hidden" name="jobRoleId" value={role.id} />
              <label htmlFor={`ttl-${a.id}`}>Link lasts (hours)</label>
              <input id={`ttl-${a.id}`} name="ttlHours" type="number" min={1} max={720} defaultValue={DEFAULT_LINK_TTL_HOURS} />
              <label className="check">
                <input type="checkbox" name="timingSignalsOff" />
                Switch timing signals off for this candidate (reasonable adjustment)
              </label>
              <p>
                <button type="submit">Invite candidate</button>
              </p>
            </ActionForm>
          )}

          {a.links.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th scope="col">Candidate reference</th>
                  <th scope="col">Status</th>
                  <th scope="col">Timing signals</th>
                  <th scope="col">Link expires</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {a.links.map((l) => (
                  <tr key={l.linkId}>
                    <td>
                      <code>{l.candidateRef}</code>
                    </td>
                    <td className="status">
                      {STATUS_LABELS[l.status]}
                      {canReport && l.status === "completed" && l.sessionId && (
                        <>
                          {" "}
                          <Link href={`/candidates/${l.sessionId}`}>View report</Link>
                        </>
                      )}
                    </td>
                    <td>{l.timingSignalsEnabled ? "On" : "Off (adjustment)"}</td>
                    <td>{formatDateTime(l.expiresAt)}</td>
                    <td>
                      {canInvite && (l.status === "not_started" || l.status === "expired" || l.status === "revoked") && !a.closed && (
                        <ActionForm action={reissueAction} label={`Reissue link for ${l.candidateRef}`}>
                          <input type="hidden" name="linkId" value={l.linkId} />
                          <input type="hidden" name="jobRoleId" value={role.id} />
                          <button type="submit" className="secondary">
                            Reissue link
                          </button>
                        </ActionForm>
                      )}
                      {canInvite && (l.status === "not_started" || l.status === "in_progress") && (
                        <ActionForm action={revokeAction} label={`Revoke link for ${l.candidateRef}`}>
                          <input type="hidden" name="linkId" value={l.linkId} />
                          <input type="hidden" name="jobRoleId" value={role.id} />
                          <button type="submit" className="secondary">
                            Revoke
                          </button>
                        </ActionForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {!a.closed && (
            <ActionForm action={closeAssessmentAction} label={`Close ${a.templateName}`}>
              <input type="hidden" name="assessmentId" value={a.id} />
              <input type="hidden" name="jobRoleId" value={role.id} />
              <p>
                <button type="submit" className="secondary">
                  Close assessment to new candidates
                </button>
              </p>
            </ActionForm>
          )}
        </section>
      ))}

      {!role.archived && (
        <ActionForm action={archiveRoleAction} label="Archive role">
          <input type="hidden" name="jobRoleId" value={role.id} />
          <p>
            <button type="submit" className="secondary">
              Archive role
            </button>
          </p>
        </ActionForm>
      )}
    </main>
  );
}
