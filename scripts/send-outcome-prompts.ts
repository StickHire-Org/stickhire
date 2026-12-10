/**
 * Sends the outcome emails that are due now, as the worker does each
 * morning at 08:00 London time. For trying the outcome loop locally and
 * for the end-to-end tests. Usage: pnpm outcomes:send
 */
import { createDb } from "@/db/client";
import { env } from "@/lib/env";
import { sendDueOutcomePrompts, smtpMailer } from "@/lib/outcomes";

async function main() {
  const { db, pool } = createDb(env().DATABASE_URL);
  try {
    const sent = await sendDueOutcomePrompts(db, { mailer: smtpMailer(), baseUrl: env().AUTH_URL });
    console.log(`Outcome emails sent: ${sent}`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
