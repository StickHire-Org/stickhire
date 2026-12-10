"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { correctStartDate, recordOutcome, recordPlacement } from "@/lib/outcomes";
import { requireUser } from "@/lib/session";
import { runAction } from "../run-action";

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");
const optional = (formData: FormData, key: string) => text(formData, key) || undefined;

export async function recordPlacementAction(sessionId: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("outcomes.record");
  return runAction(async () => {
    await recordPlacement(db(), actor, sessionId, { startDate: text(formData, "startDate") });
    revalidatePath(`/candidates/${sessionId}`);
    revalidatePath("/outcomes");
  });
}

export async function recordOutcomeAction(placementId: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("outcomes.record");
  return runAction(async () => {
    await recordOutcome(db(), actor, placementId, {
      checkpoint: optional(formData, "checkpoint"),
      result: optional(formData, "result"),
      reason: optional(formData, "reason"),
    });
    revalidatePath("/outcomes");
    revalidatePath("/candidates/[sessionId]", "page");
  });
}

export async function correctStartDateAction(placementId: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("outcomes.record");
  return runAction(async () => {
    await correctStartDate(db(), actor, placementId, { startDate: text(formData, "startDate") });
    revalidatePath("/outcomes");
    revalidatePath("/candidates/[sessionId]", "page");
  });
}
