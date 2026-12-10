/**
 * Carries out pending erasure requests now, as the worker does every hour.
 * For trying erasure locally and for the end-to-end tests.
 * Usage: pnpm erasure:run
 */
import { createDb } from "@/db/client";
import { env } from "@/lib/env";
import { processErasureRequests } from "@/lib/erasure";

async function main() {
  const { db, pool } = createDb(env().DATABASE_URL);
  try {
    const done = await processErasureRequests(db);
    console.log(`Erasure requests carried out: ${done.length}`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
