import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { type Tx, withoutAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { poolingSettings, users } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import type { CurrentUser } from "@/lib/current-user";
import { forbidden } from "@/lib/errors";
import { parse, userActor } from "@/lib/guards";
import { can } from "@/lib/permissions";

/**
 * Every pooling threshold lives in the pooling_settings table (ADR 010).
 * A change adds a row, so the table is its own history; each change is
 * also in the audit log. The limits below match the database checks:
 * a threshold can be made stricter here, never looser than approved.
 */

export interface PoolingSettings {
  minAgencies: number;
  minPlacements: number;
  minPerBand: number;
  minReportsGivenPercent: number;
  maxAgencySharePercent: number;
  copyAfterDays: number;
}

const whole = (min: number, max: number, what: string) =>
  z.coerce
    .number()
    .int(`${what}: enter a whole number.`)
    .min(min, `${what}: at least ${min}.`)
    .max(max, `${what}: at most ${max}.`);

export const settingsChangeInput = z.object({
  minAgencies: whole(5, 1000, "Minimum agencies"),
  minPlacements: whole(30, 100000, "Minimum placements"),
  minPerBand: whole(5, 10000, "Minimum per band"),
  minReportsGivenPercent: whole(70, 100, "Minimum reports given"),
  maxAgencySharePercent: whole(1, 40, "Largest share for one agency"),
  copyAfterDays: whole(30, 365, "Days before copying"),
  reason: z.string().trim().min(3, "Say why the settings are changing.").max(300, "Keep the reason under 300 characters."),
});

/** The settings in force: the latest row. The migration writes the first one. */
export async function currentPoolingSettings(tx: Tx): Promise<PoolingSettings> {
  const [row] = await tx.select().from(poolingSettings).orderBy(desc(poolingSettings.id)).limit(1);
  if (!row) throw new Error("pooling_settings has no rows; run the migrations");
  return row;
}

/** Every change, newest first, with who made it. StickHire staff. */
export async function poolingSettingsHistory(database: Db, actor: CurrentUser) {
  if (!can(actor.role, "pooling.manage")) throw forbidden();
  return withoutAgency(database, (tx) =>
    tx
      .select({ settings: poolingSettings, changedBy: users.email })
      .from(poolingSettings)
      .leftJoin(users, eq(users.id, poolingSettings.changedBy))
      .orderBy(desc(poolingSettings.id)),
  );
}

export async function changePoolingSettings(database: Db, actor: CurrentUser, input: unknown): Promise<void> {
  if (!can(actor.role, "pooling.manage")) throw forbidden();
  const { reason, ...values } = parse(settingsChangeInput, input);
  await withoutAgency(database, async (tx) => {
    await tx.insert(poolingSettings).values({ ...values, reason, changedBy: actor.id });
    await recordAudit(tx, {
      actor: userActor(actor),
      agencyId: null,
      action: "pooling_settings.changed",
      metadata: { ...values },
    });
  });
}
