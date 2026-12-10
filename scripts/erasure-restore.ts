/**
 * Re-applies erasures after a database restore (docs/ops/runbook.md).
 *
 *   Before the restore, against the live database:
 *     pnpm erasure:restore export /secure/path/erasure-codes.json
 *   After the restore, against the restored database:
 *     pnpm erasure:restore reapply /secure/path/erasure-codes.json
 *   Then delete the file.
 *
 * The file holds keyed codes and dates only, never candidate references.
 * It needs the same AUTH_SECRET as the live server to match.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createDb } from "@/db/client";
import { env } from "@/lib/env";
import { exportRestoreCodes, reapplyErasures, type RestoreCodeExport } from "@/lib/erasure";

async function main() {
  const [command, file] = process.argv.slice(2);
  const { db, pool } = createDb(env().DATABASE_URL);
  try {
    if (command === "export" && file) {
      // Written to a file, not stdout: pnpm prints its own lines to stdout.
      // Readable by the owner only; flag "wx" refuses to overwrite a file.
      const codes = await exportRestoreCodes(db);
      writeFileSync(file, `${JSON.stringify(codes, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      console.error(`Exported ${codes.length} erasure restore code(s) to ${file}.`);
    } else if (command === "reapply" && file) {
      const codes = JSON.parse(readFileSync(file, "utf8")) as RestoreCodeExport[];
      const n = await reapplyErasures(db, codes);
      console.error(`Erasures re-applied: ${n} candidate(s) erased again; ${codes.length} code(s) restored.`);
    } else {
      console.error("Usage: pnpm erasure:restore export codes.json | pnpm erasure:restore reapply codes.json");
      process.exit(2);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : "failed");
  process.exit(1);
});
