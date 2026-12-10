import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { keyedHash } from "./derived-keys";

/**
 * Fixed-window rate limits, counted in Postgres (ADR 011: no new service).
 *
 * The counter's key is a keyed hash of the IP address, email address or
 * link token, never the value itself. Old windows are deleted by the
 * daily retention job. IP addresses are read only from the header the
 * trusted proxy sets (TRUSTED_IP_HEADER); without it, IP limits are
 * skipped, which the production start-up checks refuse.
 */

export interface Limit {
  max: number;
  windowSeconds: number;
}

export const LIMITS = {
  /** Sign-in emails per address, and per IP. */
  signinEmail: { max: 5, windowSeconds: 15 * 60 },
  signinIp: { max: 30, windowSeconds: 60 * 60 },
  /** Opening or starting candidate links, per IP (tokens are unguessable; this stops scanning). */
  candidateLinkIp: { max: 60, windowSeconds: 10 * 60 },
  /** Workspace API calls (autosave, telemetry every 5 s, runs, assistant), per link. */
  candidateApiToken: { max: 240, windowSeconds: 60 },
  candidateApiIp: { max: 600, windowSeconds: 60 },
  /** The outcome email page and its buttons, per IP. */
  outcomeLinkIp: { max: 30, windowSeconds: 10 * 60 },
  /** CSP violation reports, per IP. */
  cspReportIp: { max: 60, windowSeconds: 60 },
} as const satisfies Record<string, Limit>;

export type Bucket = keyof typeof LIMITS;

/**
 * For end-to-end tests only: many sign-ins as the same synthetic users.
 * Refused in staging and production by the start-up checks (src/lib/env.ts).
 */
const relaxed = () => process.env.RATE_LIMIT_RELAXED === "true";

/**
 * Counts one request. Returns false when the limit for this window is
 * already reached (the request should be refused).
 */
export async function allow(database: Db, bucket: Bucket, key: string, now = new Date()): Promise<boolean> {
  const limit = LIMITS[bucket];
  const max = relaxed() ? limit.max * 100 : limit.max;
  const windowMs = limit.windowSeconds * 1000;
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const keyHash = keyedHash("rate-limit", `${bucket}:${key}`);
  const [row] = await database
    .insert(rateLimits)
    .values({ bucket, keyHash, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.bucket, rateLimits.keyHash, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });
  return row!.count <= max;
}

/**
 * The client's IP address, from the trusted proxy's header only. If the
 * header holds a list (X-Forwarded-For), the last entry is the one the
 * trusted proxy added; anything before it came from the client and could
 * be forged. Returns null when no trusted header is configured.
 */
export function clientIp(headers: Headers, headerName = process.env.TRUSTED_IP_HEADER): string | null {
  if (!headerName) return null;
  const value = headers.get(headerName);
  if (!value) return null;
  const last = value.split(",").pop()!.trim();
  return last === "" ? null : last;
}

/** Checks the IP limit (if an IP is known) and any other keys; all must allow. */
export async function allowAll(database: Db, checks: [Bucket, string | null][], now = new Date()): Promise<boolean> {
  let ok = true;
  for (const [bucket, key] of checks) {
    if (key === null) continue;
    if (!(await allow(database, bucket, key, now))) ok = false;
  }
  return ok;
}
