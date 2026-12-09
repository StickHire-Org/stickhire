/**
 * Shared helpers for owner-only scripts (create-agency, seed). These run
 * as the database owner from a trusted machine, never from the web app.
 */
import { createDb } from "@/db/client";
import { recordAudit } from "@/lib/audit";
import { agencies, users } from "@/db/schema";

export function ownerDb() {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error("DATABASE_OWNER_URL is not set");
  return createDb(url);
}

/** Creates an agency and its first admin in one transaction. */
export async function createAgencyWithAdmin(
  database: ReturnType<typeof ownerDb>["db"],
  input: { name: string; adminEmail: string; adminName?: string; privacyContactEmail?: string },
) {
  return database.transaction(async (tx) => {
    const [agency] = await tx
      .insert(agencies)
      .values({ name: input.name, privacyContactEmail: input.privacyContactEmail?.trim().toLowerCase() ?? null })
      .returning();
    if (!agency) throw new Error("Insert returned no row");
    const [admin] = await tx
      .insert(users)
      .values({
        email: input.adminEmail.trim().toLowerCase(),
        name: input.adminName ?? null,
        role: "agency_admin",
        agencyId: agency.id,
      })
      .returning();
    if (!admin) throw new Error("Insert returned no row");
    await recordAudit(tx, {
      actor: { kind: "system" },
      agencyId: agency.id,
      action: "agency.created",
      targetType: "agency",
      targetId: agency.id,
      metadata: { adminUserId: admin.id },
    });
    return { agency, admin };
  });
}
