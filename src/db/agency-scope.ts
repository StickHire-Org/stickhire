import { sql } from "drizzle-orm";
import type { Db } from "./client";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Runs fn in a transaction that can see only one agency's rows.
 *
 * It sets the Postgres setting app.agency_id for this transaction only
 * (the `true` argument to set_config). The row-level security policies in
 * drizzle/0001_security.sql compare every row's agency_id with it. When the
 * transaction ends the setting is gone, so a pooled connection never
 * carries one agency's context into another request.
 */
export async function withAgency<T>(database: Db, agencyId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.agency_id', ${agencyId}, true)`);
    return fn(tx);
  });
}

/**
 * Runs fn in a transaction with no agency context: agency tables return no
 * rows. Used for actions by StickHire staff and for audit entries that do
 * not belong to an agency.
 */
export async function withoutAgency<T>(database: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return database.transaction(async (tx) => fn(tx));
}
