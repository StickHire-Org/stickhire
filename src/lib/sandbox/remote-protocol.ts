import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign, verify } from "node:crypto";
import { z } from "zod";
import { LANGUAGES } from "@/db/schema";

/**
 * The wire protocol between the worker and the sandbox host (ADR 012).
 *
 * The worker signs each request with an Ed25519 private key. The sandbox
 * host holds only the public key, which is not a secret: taking over the
 * host gives nothing that can sign requests.
 *
 * A request carries code and nothing else: no run, session, agency or
 * candidate ID ever reaches the sandbox host.
 */

export const RUN_PATH = "/run";
export const HEALTH_PATH = "/health";
/** Two code files of up to 50,000 characters each, JSON-escaped, with room to spare. */
export const MAX_REQUEST_BYTES = 1024 * 1024;
/** A request older or newer than this is refused, and its nonce is remembered this long. */
export const MAX_CLOCK_SKEW_MS = 60_000;

export const HEADERS = {
  timestamp: "x-sandbox-timestamp",
  nonce: "x-sandbox-nonce",
  signature: "x-sandbox-signature",
} as const;

const code = z.string().max(50_000);

export const runRequest = z
  .object({
    language: z.enum(LANGUAGES),
    solution: code,
    tests: code,
    hidden: z.boolean(),
  })
  .strict();
export type RunRequest = z.infer<typeof runRequest>;

export const runResponse = z
  .object({
    status: z.enum(["passed", "failed", "error", "timeout"]),
    passCount: z.number().int().min(0),
    failCount: z.number().int().min(0),
    durationMs: z.number().int().min(0),
    output: z.string().max(128 * 1024),
  })
  .strict();

/** What is signed: a version label, the method and path, the timestamp, the nonce and the body's hash. */
export function signingString(timestamp: string, nonce: string, body: string): string {
  const digest = createHash("sha256").update(body, "utf8").digest("hex");
  return ["stickhire-sandbox-v1", "POST", RUN_PATH, timestamp, nonce, digest].join("\n");
}

/** Keys travel as base64 DER: PKCS#8 for the private key, SPKI for the public key. */
export function privateKeyFrom(base64: string): KeyObject {
  const key = createPrivateKey({ key: Buffer.from(base64, "base64"), format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("The sandbox signing key must be an Ed25519 key");
  return key;
}

export function publicKeyFrom(base64: string): KeyObject {
  const key = createPublicKey({ key: Buffer.from(base64, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("The sandbox verify key must be an Ed25519 key");
  return key;
}

export function signRequest(key: KeyObject, timestamp: string, nonce: string, body: string): string {
  return sign(null, Buffer.from(signingString(timestamp, nonce, body)), key).toString("base64");
}

export function verifyRequest(key: KeyObject, timestamp: string, nonce: string, body: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(signingString(timestamp, nonce, body)), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}
