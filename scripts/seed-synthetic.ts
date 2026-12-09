/**
 * Seeds SYNTHETIC demo data: two fictional agencies and their staff.
 * Every name says "Synthetic" and every email uses the reserved
 * .example domain, so nothing here can be mistaken for a real customer.
 * Usage: pnpm db:seed
 */
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { createAgencyWithAdmin, ownerDb } from "./admin";

export const SYNTHETIC = {
  agencyA: { name: "Synthetic Agency A", adminEmail: "admin@agency-a.example", recruiterEmail: "recruiter@agency-a.example" },
  agencyB: { name: "Synthetic Agency B", adminEmail: "admin@agency-b.example", recruiterEmail: "recruiter@agency-b.example" },
  staffEmail: "staff@stickhire.example",
} as const;

async function main() {
  const { db, pool } = ownerDb();
  try {
    const [already] = await db.select().from(users).where(eq(users.email, SYNTHETIC.agencyA.adminEmail));
    if (already) {
      console.log("Synthetic data already present; nothing to do.");
      return;
    }
    for (const a of [SYNTHETIC.agencyA, SYNTHETIC.agencyB]) {
      const { agency } = await createAgencyWithAdmin(db, { name: a.name, adminEmail: a.adminEmail, adminName: "Synthetic Admin" });
      await db.insert(users).values({ email: a.recruiterEmail, name: "Synthetic Recruiter", role: "recruiter", agencyId: agency.id });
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
