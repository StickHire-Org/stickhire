"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult, IssuedLinkView } from "@/components/action-form";
import { db } from "@/db/client";
import { closeAssessment, createAssessment, inviteCandidate, reissueLink } from "@/lib/assessments";
import type { IssuedLink } from "@/lib/candidate-links";
import { revokeCandidateLink } from "@/lib/candidate-links";
import { env } from "@/lib/env";
import { archiveJobRole } from "@/lib/job-roles";
import { requireUser } from "@/lib/session";
import { runAction } from "../../run-action";

function toView(link: IssuedLink): IssuedLinkView {
  return {
    url: new URL(`/a/${link.token}`, env().AUTH_URL).toString(),
    candidateRef: link.candidateRef,
    expiresAt: link.expiresAt.toISOString(),
  };
}

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

export async function createAssessmentAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("roles.manage");
  return runAction(async () => {
    await createAssessment(db(), actor, {
      jobRoleId: text(formData, "jobRoleId"),
      templateVersionId: text(formData, "templateVersionId"),
    });
    revalidatePath(`/roles/${text(formData, "jobRoleId")}`);
  });
}

export async function inviteAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("candidates.invite");
  return runAction(async () => {
    const link = await inviteCandidate(db(), actor, {
      assessmentId: text(formData, "assessmentId"),
      ttlHours: text(formData, "ttlHours") || undefined,
      timingSignalsOff: formData.get("timingSignalsOff") === "on",
    });
    revalidatePath(`/roles/${text(formData, "jobRoleId")}`);
    return { issued: toView(link) };
  });
}

export async function reissueAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("candidates.invite");
  return runAction(async () => {
    const link = await reissueLink(db(), actor, text(formData, "linkId"));
    revalidatePath(`/roles/${text(formData, "jobRoleId")}`);
    return { issued: toView(link) };
  });
}

export async function revokeAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("candidates.invite");
  return runAction(async () => {
    await revokeCandidateLink(db(), actor, text(formData, "linkId"));
    revalidatePath(`/roles/${text(formData, "jobRoleId")}`);
  });
}

export async function closeAssessmentAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("roles.manage");
  return runAction(async () => {
    await closeAssessment(db(), actor, text(formData, "assessmentId"));
    revalidatePath(`/roles/${text(formData, "jobRoleId")}`);
  });
}

export async function archiveRoleAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("roles.manage");
  return runAction(async () => {
    await archiveJobRole(db(), actor, text(formData, "jobRoleId"));
    revalidatePath(`/roles/${text(formData, "jobRoleId")}`);
  });
}
