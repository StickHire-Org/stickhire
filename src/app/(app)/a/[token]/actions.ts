"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { startCandidateSession } from "@/lib/candidate-links";
import { AppError } from "@/lib/errors";
import { allowRequest } from "@/lib/request-limits";
import { resumeCookieName, resumeCookieOptions } from "./resume-cookie";

const MESSAGES: Record<string, string> = {
  invalid: "This link is not valid.",
  revoked: "This link has been withdrawn. Please contact the agency that sent it.",
  expired: "This link has expired. Please contact the agency that sent it.",
  closed: "This assessment is closed. Please contact the agency that sent it.",
  unavailable: "This assessment is not available yet. Please contact the agency that sent it.",
  already_started: "This assessment has already been started.",
  notice_changed: "The notice has been updated. Please reload the page and read it again.",
};

export async function startAction(token: string, _prev: ActionResult, formData: FormData): Promise<ActionResult> {
  if (!(await allowRequest("candidateLinkIp"))) return { error: "Too many requests. Please wait a few minutes and try again." };
  let result;
  try {
    result = await startCandidateSession(db(), token, {
      acknowledged: formData.get("acknowledged") === "on",
      noticeVersion: String(formData.get("noticeVersion") ?? ""),
      timingSignalsEnabled: formData.get("timingSignalsOff") !== "on",
    });
  } catch (err) {
    if (err instanceof AppError) return { error: err.message };
    throw err;
  }
  if (result.status !== "started") return { error: MESSAGES[result.status] ?? "Something went wrong." };

  (await cookies()).set(resumeCookieName(token), result.resumeSecret, resumeCookieOptions);
  redirect(`/a/${token}`);
}
