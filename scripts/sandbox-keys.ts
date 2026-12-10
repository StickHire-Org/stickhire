/**
 * Makes a key pair for the worker and the sandbox host (ADR 012):
 * `pnpm sandbox:keys`.
 *
 * SANDBOX_SIGNING_KEY is a secret: it goes only into the worker's secret
 * store (Secrets Manager in production, .env locally). SANDBOX_VERIFY_KEY
 * is the matching public key and is not a secret: it goes in the sandbox
 * host's configuration. Nothing is written to disk.
 */
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
console.log("# Worker only (secret):");
console.log(`SANDBOX_SIGNING_KEY=${privateKey.export({ format: "der", type: "pkcs8" }).toString("base64")}`);
console.log("# Sandbox host (public, not a secret):");
console.log(`SANDBOX_VERIFY_KEY=${publicKey.export({ format: "der", type: "spki" }).toString("base64")}`);
