import { createHmac } from "node:crypto";

/**
 * The pooling key and the keyed agency code (ADR 010).
 *
 * A pooled record carries a keyed one-way code for its agency instead of
 * the agency's ID: HMAC-SHA256 of the agency ID under POOLING_KEY. Without
 * the key, the code cannot be turned back into an agency or recomputed
 * from one. The key lives only in the app's environment (a secrets
 * manager in production): never in the database, never in the repo, and
 * never in a log or error message. Who holds the backup copy is recorded
 * in docs/adr/010-pooling-and-protection.md.
 *
 * Pooling is off unless POOLING_ENABLED is "true" (the calibration feature
 * flag). When it is off nothing is copied and the report is not shown.
 */

export function poolingEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.POOLING_ENABLED === "true";
}

/** At least 32 random bytes. Generate with: openssl rand -base64 32 */
export const MIN_KEY_BYTES = 32;

/**
 * Reads the key. The error messages name the variable but never include
 * its value, so a misconfigured key cannot end up in a log.
 */
export function poolingKey(source: Record<string, string | undefined> = process.env): Buffer {
  const raw = source.POOLING_KEY;
  if (!raw) throw new Error("POOLING_KEY is not set. Pooling needs it (see docs/adr/010-pooling-and-protection.md).");
  const key = Buffer.from(raw, "base64");
  if (key.length < MIN_KEY_BYTES) throw new Error(`POOLING_KEY must be at least ${MIN_KEY_BYTES} bytes, base64-encoded.`);
  return key;
}

/** The keyed one-way code for an agency: 64 hex characters. */
export function agencyCode(agencyId: string, key: Buffer): string {
  return createHmac("sha256", key).update(agencyId).digest("hex");
}
