/**
 * Creates an agency and its first admin. Run by StickHire staff:
 *   pnpm create-agency --name "Agency name" --admin-email admin@agency.example
 */
import { parseArgs } from "node:util";
import { z } from "zod";
import { createAgencyWithAdmin, ownerDb } from "./admin";

const { values } = parseArgs({
  options: {
    name: { type: "string" },
    "admin-email": { type: "string" },
    "admin-name": { type: "string" },
  },
});

const input = z
  .object({
    name: z.string().trim().min(1).max(200),
    adminEmail: z.email().max(320),
    adminName: z.string().trim().max(200).optional(),
  })
  .safeParse({ name: values.name, adminEmail: values["admin-email"], adminName: values["admin-name"] });

if (!input.success) {
  console.error('Usage: pnpm create-agency --name "Agency name" --admin-email admin@agency.example [--admin-name "Name"]');
  console.error(input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"));
  process.exit(1);
}

const { db, pool } = ownerDb();
createAgencyWithAdmin(db, input.data)
  .then(({ agency, admin }) => console.log(`Created agency ${agency.id} with admin ${admin.email}`))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
