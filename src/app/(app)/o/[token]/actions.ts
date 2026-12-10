"use server";

import { db } from "@/db/client";
import { AppError } from "@/lib/errors";
import { recordOutcomeByLink } from "@/lib/outcomes";
import { allowRequest } from "@/lib/request-limits";

export type LinkResult = { error?: string; done?: boolean } | undefined;

/** A button press on the outcome page (a POST). Opening the page never gets here. */
export async function answerAction(token: string, _prev: LinkResult, formData: FormData): Promise<LinkResult> {
  if (!(await allowRequest("outcomeLinkIp"))) return { error: "Too many requests. Please wait a few minutes and try again." };
  const reason = String(formData.get("reason") ?? "");
  try {
    await recordOutcomeByLink(db(), token, {
      result: String(formData.get("result") ?? ""),
      reason: reason === "" ? undefined : reason,
    });
    return { done: true };
  } catch (err) {
    if (err instanceof AppError) return { error: err.message };
    throw err;
  }
}
