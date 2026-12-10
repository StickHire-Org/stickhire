import { eq } from "drizzle-orm";
import { z } from "zod";
import { withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { agencies, MAX_ASSESSMENT_RETENTION_MONTHS, MIN_ASSESSMENT_RETENTION_MONTHS } from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { parse, requireAgency, userActor } from "./guards";

export interface AgencySettings {
  name: string;
  privacyContactEmail: string | null;
  workRetentionDays: number;
  rebateWindowDays: number;
  day30Prompts: boolean;
  assessmentRetentionMonths: number;
}

export const settingsInput = z.object({
  privacyContactEmail: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(320)),
  workRetentionDays: z.coerce
    .number()
    .int("Enter a whole number of days.")
    .min(1, "Keep work for at least 1 day.")
    .max(365, "Keep work for at most 365 days."),
  rebateWindowDays: z.coerce
    .number()
    .int("Enter a whole number of days.")
    .min(1, "The rebate window is at least 1 day.")
    .max(365, "The rebate window is at most 365 days.")
    .optional(),
  day30Prompts: z.boolean().optional(),
  assessmentRetentionMonths: z.coerce
    .number()
    .int("Enter a whole number of months.")
    .min(MIN_ASSESSMENT_RETENTION_MONTHS, `Keep assessments for at least ${MIN_ASSESSMENT_RETENTION_MONTHS} months.`)
    .max(MAX_ASSESSMENT_RETENTION_MONTHS, `Keep assessments for at most ${MAX_ASSESSMENT_RETENTION_MONTHS} months.`)
    .optional(),
});

/** Read by any agency user: the invite page needs to know if the contact is set. */
export async function getAgencySettings(database: Db, actor: CurrentUser): Promise<AgencySettings> {
  const { agencyId } = requireAgency(actor, "dashboard.view");
  return withAgency(database, agencyId, async (tx) => {
    const [row] = await tx
      .select({
        name: agencies.name,
        privacyContactEmail: agencies.privacyContactEmail,
        workRetentionDays: agencies.workRetentionDays,
        rebateWindowDays: agencies.rebateWindowDays,
        day30Prompts: agencies.day30Prompts,
        assessmentRetentionMonths: agencies.assessmentRetentionMonths,
      })
      .from(agencies)
      .where(eq(agencies.id, agencyId));
    if (!row) throw new Error("Agency not found for signed-in user");
    return row;
  });
}

export async function updateAgencySettings(database: Db, actor: CurrentUser, input: unknown): Promise<void> {
  const a = requireAgency(actor, "settings.manage");
  const values = parse(settingsInput, input);
  await withAgency(database, a.agencyId, async (tx) => {
    await tx.update(agencies).set(values).where(eq(agencies.id, a.agencyId));
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "settings.updated",
      targetType: "agency",
      targetId: a.agencyId,
      metadata: {
        workRetentionDays: values.workRetentionDays,
        rebateWindowDays: values.rebateWindowDays ?? null,
        day30Prompts: values.day30Prompts ?? null,
        assessmentRetentionMonths: values.assessmentRetentionMonths ?? null,
      },
    });
  });
}
