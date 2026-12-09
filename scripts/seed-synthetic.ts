/**
 * Seeds SYNTHETIC demo data: two fictional agencies and their staff.
 * Every name says "Synthetic" and every email uses the reserved
 * .example domain, so nothing here can be mistaken for a real customer.
 * Usage: pnpm db:seed
 */
import { eq } from "drizzle-orm";
import { assessments, jobRoles, taskTemplates, taskTemplateVersions, users } from "@/db/schema";
import { createAgencyWithAdmin, ownerDb } from "./admin";

export const SYNTHETIC = {
  agencyA: {
    name: "Synthetic Agency A",
    adminEmail: "admin@agency-a.example",
    recruiterEmail: "recruiter@agency-a.example",
    privacyContactEmail: "privacy@agency-a.example",
  },
  agencyB: {
    name: "Synthetic Agency B",
    adminEmail: "admin@agency-b.example",
    recruiterEmail: "recruiter@agency-b.example",
    privacyContactEmail: "privacy@agency-b.example",
  },
  staffEmail: "staff@stickhire.example",
} as const;

/** One synthetic role with one task and an open assessment, for demos. */
async function seedDemoRole(db: ReturnType<typeof ownerDb>["db"], agencyId: string, createdBy: string) {
  const [role] = await db
    .insert(jobRoles)
    .values({ agencyId, title: "Synthetic role: Backend Engineer", description: "Synthetic demo role.", createdBy })
    .returning();
  const [template] = await db
    .insert(taskTemplates)
    .values({ agencyId, name: "Synthetic task: fix a failing function", createdBy })
    .returning();
  const [version] = await db
    .insert(taskTemplateVersions)
    .values({
      agencyId,
      templateId: template!.id,
      version: 1,
      createdBy,
      instructions:
        "SYNTHETIC DEMO TASK.\n\nA function that totals an order returns the wrong amount when a discount is applied. Find the bug, fix it, and add a test that would have caught it. Explain your change in a short note.",
      timeLimitMinutes: 30,
      assistantEnabled: true,
      rubric: [
        { name: "Correctness", description: "The bug is fixed and existing behaviour is kept.", weight: 50 },
        { name: "Testing", description: "A test that fails before the fix and passes after.", weight: 30 },
        { name: "Explanation", description: "A clear note on the cause and the fix.", weight: 20 },
      ],
    })
    .returning();
  await db.insert(assessments).values({ agencyId, jobRoleId: role!.id, templateVersionId: version!.id, createdBy });
}

async function main() {
  const { db, pool } = ownerDb();
  try {
    const [already] = await db.select().from(users).where(eq(users.email, SYNTHETIC.agencyA.adminEmail));
    if (already) {
      console.log("Synthetic data already present; nothing to do.");
      return;
    }
    for (const a of [SYNTHETIC.agencyA, SYNTHETIC.agencyB]) {
      const { agency, admin } = await createAgencyWithAdmin(db, {
        name: a.name,
        adminEmail: a.adminEmail,
        adminName: "Synthetic Admin",
        privacyContactEmail: a.privacyContactEmail,
      });
      await db.insert(users).values({ email: a.recruiterEmail, name: "Synthetic Recruiter", role: "recruiter", agencyId: agency.id });
      await seedDemoRole(db, agency.id, admin.id);
    }
    await db.insert(users).values({ email: SYNTHETIC.staffEmail, name: "Synthetic Staff", role: "stickhire_staff" });
    console.log("Seeded synthetic agencies A and B, their staff, and one StickHire staff user.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
