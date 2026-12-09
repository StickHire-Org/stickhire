import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "@/lib/env";
import * as schema from "./schema";

/**
 * The app's database connection. It connects as stickhire_app, a role
 * that row-level security always applies to. Agency data must be read
 * through withAgency() in ./agency-scope.ts.
 */
export function createDb(connectionString: string) {
  const pool = new Pool({ connectionString, max: 10 });
  return { db: drizzle(pool, { schema }), pool };
}

export type Db = ReturnType<typeof createDb>["db"];

// One pool per server process. In development, Next.js reloads modules,
// so the pool is kept on globalThis to avoid opening a new one each time.
const globalForDb = globalThis as unknown as { stickhireDb?: Db };

export function db(): Db {
  globalForDb.stickhireDb ??= createDb(env().DATABASE_URL).db;
  return globalForDb.stickhireDb;
}
