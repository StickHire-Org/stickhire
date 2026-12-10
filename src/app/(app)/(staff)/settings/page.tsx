import { revalidatePath } from "next/cache";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { MAX_ASSESSMENT_RETENTION_MONTHS, MIN_ASSESSMENT_RETENTION_MONTHS } from "@/db/schema";
import { getAgencySettings, updateAgencySettings } from "@/lib/agency-settings";
import { requireUser } from "@/lib/session";
import { runAction } from "../run-action";

async function saveSettings(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  "use server";
  const actor = await requireUser("settings.manage");
  return runAction(async () => {
    await updateAgencySettings(db(), actor, {
      privacyContactEmail: formData.get("privacyContactEmail"),
      workRetentionDays: formData.get("workRetentionDays"),
      rebateWindowDays: formData.get("rebateWindowDays"),
      day30Prompts: formData.get("day30Prompts") === "on",
      assessmentRetentionMonths: formData.get("assessmentRetentionMonths"),
    });
    revalidatePath("/settings");
    return {};
  });
}

export default async function SettingsPage() {
  const user = await requireUser("settings.manage");
  const settings = await getAgencySettings(db(), user);
  return (
    <main>
      <h1>Agency settings</h1>
      <p>{settings.name}</p>
      <ActionForm action={saveSettings} label="Agency settings">
        <label htmlFor="privacyContactEmail">Privacy contact email</label>
        <p id="contact-help">
          Shown to candidates in the notice, for requests about their data, human review and adjustments. Use a shared
          agency address rather than a person&apos;s. Candidates cannot be invited until this is set.
        </p>
        <input
          id="privacyContactEmail"
          name="privacyContactEmail"
          type="email"
          required
          defaultValue={settings.privacyContactEmail ?? ""}
          aria-describedby="contact-help"
        />
        <label htmlFor="workRetentionDays">Keep submitted work and assistant conversations for (days)</label>
        <input
          id="workRetentionDays"
          name="workRetentionDays"
          type="number"
          min={1}
          max={365}
          required
          defaultValue={settings.workRetentionDays}
        />
        <label htmlFor="assessmentRetentionMonths">Keep assessments and scores for (months)</label>
        <p id="assessment-retention-help">
          Counted from the end of each assessment. Covers the assessment record, scores, integrity flags and their reviews,
          and rubric marks. At least {MIN_ASSESSMENT_RETENTION_MONTHS} months. An assessment is never deleted while its
          placement record is still kept.
        </p>
        <input
          id="assessmentRetentionMonths"
          name="assessmentRetentionMonths"
          type="number"
          min={MIN_ASSESSMENT_RETENTION_MONTHS}
          max={MAX_ASSESSMENT_RETENTION_MONTHS}
          required
          defaultValue={settings.assessmentRetentionMonths}
          aria-describedby="assessment-retention-help"
        />
        <label htmlFor="rebateWindowDays">Rebate window (days)</label>
        <p id="window-help">
          At the end of this window, StickHire emails the recruiter who recorded a placement to ask whether the hire stayed.
          The window is copied onto each placement when it is recorded, so changing it here does not change existing placements.
        </p>
        <input
          id="rebateWindowDays"
          name="rebateWindowDays"
          type="number"
          min={1}
          max={365}
          required
          defaultValue={settings.rebateWindowDays}
          aria-describedby="window-help"
        />
        <label className="check">
          <input type="checkbox" name="day30Prompts" defaultChecked={settings.day30Prompts} />
          Also ask 30 days after the start date
        </label>
        <p>
          <button type="submit">Save settings</button>
        </p>
      </ActionForm>
    </main>
  );
}
