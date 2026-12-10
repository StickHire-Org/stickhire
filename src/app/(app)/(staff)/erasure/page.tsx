import { revalidatePath } from "next/cache";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { BACKUP_RETENTION_DAYS } from "@/lib/candidate-notice";
import { ERASURE_PERIOD_DAYS } from "@/db/schema";
import { listErasureRequests, requestErasure } from "@/lib/erasure";
import { formatDateTime, formatDay } from "@/lib/london";
import { requireUser } from "@/lib/session";
import { runAction } from "../run-action";
import { ErasureTable } from "./erasure-table";

async function raise(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  "use server";
  const actor = await requireUser("erasure.request");
  return runAction(async () => {
    await requestErasure(db(), actor, { candidateRef: formData.get("candidateRef") });
    revalidatePath("/erasure");
  });
}

/**
 * For agency admins: ask StickHire to erase a candidate's data. The agency
 * is the controller and decides on the candidate's request; StickHire
 * carries it out.
 */
export default async function ErasurePage() {
  const user = await requireUser("erasure.request");
  const rows = await listErasureRequests(db(), user);
  return (
    <main>
      <h1>Erase a candidate&apos;s data</h1>
      <p>
        When a candidate asks your agency to delete their data and you agree, enter their candidate reference (shown on
        their report). StickHire deletes it within {ERASURE_PERIOD_DAYS} days; in practice the job runs every hour.
      </p>
      <p>Deleted: every assessment link and assessment for that reference, with its timing signals, submitted work,
        assistant conversation, code runs, scores, integrity flags and their reviews, rubric marks, placement, start-date
        corrections, outcome emails and outcomes. Audit log entries are kept but no longer point to the candidate.</p>
      <p>
        A pooled copy made before the request cannot be found, so it stays. A request made before the copy stops the
        copy. Deleted data can remain in backups for up to {BACKUP_RETENTION_DAYS} days; if a backup is restored, the
        erasure is carried out again.
      </p>
      <ActionForm action={raise} label="Erasure request">
        <label htmlFor="candidateRef">Candidate reference</label>
        <input id="candidateRef" name="candidateRef" required autoComplete="off" />
        <p>
          <button type="submit">Request erasure</button>
        </p>
      </ActionForm>
      <h2>Requests</h2>
      <p>Only the request ID, dates and result are kept. The candidate reference is removed once the data is erased.</p>
      <ErasureTable
        rows={rows.map((r) => ({
          id: r.id,
          requested: formatDateTime(r.requestedAt),
          dueBy: formatDay(r.dueBy),
          erased: r.erasedAt ? formatDateTime(r.erasedAt) : null,
          result: r.result,
        }))}
      />
    </main>
  );
}
