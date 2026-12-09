import { createHash, randomBytes } from "node:crypto";

/** 32 random bytes (256 bits), URL-safe. Used for candidate links and resume secrets. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * SHA-256 of a token. Only hashes are stored. A fast hash is enough because
 * the tokens are random, not passwords a person chose.
 */
export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}
