"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { markCriterion, reviewFlag } from "@/lib/reports";
import { requireUser } from "@/lib/session";
import { runAction } from "../../run-action";

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

export async function markAction(sessionId: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("work.mark");
  return runAction(async () => {
    await markCriterion(db(), actor, sessionId, {
      criterionIndex: text(formData, "criterionIndex"),
      mark: text(formData, "mark") || undefined,
    });
    revalidatePath(`/candidates/${sessionId}`);
  });
}

export async function reviewFlagAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("flags.review");
  return runAction(async () => {
    const { sessionId } = await reviewFlag(db(), actor, text(formData, "flagId"), {
      decision: text(formData, "decision") || undefined,
      note: text(formData, "note"),
    });
    revalidatePath(`/candidates/${sessionId}`);
    revalidatePath("/review");
  });
}
