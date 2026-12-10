import { createHmac, hkdfSync } from "node:crypto";

/**
 * Keys derived from AUTH_SECRET for keyed hashes the app keeps for a short
 * time (ADR 011). Each use has its own label, so one cannot stand in for
 * another. Rotating AUTH_SECRET resets rate-limit counters and makes
 * existing erasure restore codes unmatchable: export and re-apply them
 * first (see docs/ops/runbook.md).
 */
export type KeyUse = "rate-limit" | "erasure-restore-code";

export function derivedKey(use: KeyUse, secret = process.env.AUTH_SECRET): Buffer {
  if (!secret) throw new Error("AUTH_SECRET is not set.");
  return Buffer.from(hkdfSync("sha256", secret, "stickhire", use, 32));
}

export function keyedHash(use: KeyUse, value: string, secret?: string): Buffer {
  return createHmac("sha256", derivedKey(use, secret)).update(value).digest();
}
