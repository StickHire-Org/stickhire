"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { AppError } from "@/lib/errors";
import { requireUser } from "@/lib/session";
import { changeRole, inviteUser, setActive } from "@/lib/team";

/** Turns a known error into a message for the form; rethrows anything else. */
async function run(fn: () => Promise<unknown>): Promise<ActionResult> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AppError) return { error: err.message };
    throw err;
  }
  revalidatePath("/team");
  return {};
}

export async function inviteAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("team.manage");
  return run(() =>
    inviteUser(db(), actor, {
      email: formData.get("email"),
      name: formData.get("name") || undefined,
      role: formData.get("role"),
    }),
  );
}

export async function changeRoleAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("team.manage");
  return run(() => changeRole(db(), actor, { userId: formData.get("userId"), role: formData.get("role") }));
}

export async function setActiveAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const actor = await requireUser("team.manage");
  const active = formData.get("active") === "true";
  return run(() => setActive(db(), actor, { userId: formData.get("userId") }, active));
}
