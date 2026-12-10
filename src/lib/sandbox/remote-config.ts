import type { KeyObject } from "node:crypto";
import { privateKeyFrom, publicKeyFrom } from "./remote-protocol";

/**
 * Settings for the remote sandbox (ADR 012), checked at start-up. Messages
 * name the setting, never its value.
 */

type Source = Record<string, string | undefined>;

export type WorkerSandbox =
  | { kind: "local"; runtime?: string }
  | { kind: "remote"; url: string; signingKey: KeyObject; caFile?: string };

/**
 * The worker runs code through the sandbox host when SANDBOX_URL is set,
 * and in local Docker otherwise. A deployed worker (DEPLOY_ENV set) must
 * use the host over HTTPS with the private CA: it holds the database
 * credentials, so it must never run candidate code itself.
 */
export function workerSandbox(env: Source): { config: WorkerSandbox | null; problems: string[] } {
  const deployed = !!env.DEPLOY_ENV;
  const problems: string[] = [];
  if (!env.SANDBOX_URL) {
    if (deployed) problems.push("SANDBOX_URL must be set on a deployed worker: candidate code runs only on the sandbox host");
    return { config: problems.length ? null : { kind: "local", runtime: env.SANDBOX_RUNTIME || undefined }, problems };
  }
  let url: URL | null = null;
  try {
    url = new URL(env.SANDBOX_URL);
  } catch {
    problems.push("SANDBOX_URL must be a URL");
  }
  if (url && deployed && url.protocol !== "https:") problems.push("SANDBOX_URL must use https on a deployed worker");
  if (deployed && !env.SANDBOX_CA_FILE) problems.push("SANDBOX_CA_FILE must name the private CA certificate on a deployed worker");
  let signingKey: KeyObject | null = null;
  try {
    signingKey = privateKeyFrom(env.SANDBOX_SIGNING_KEY ?? "");
  } catch {
    problems.push("SANDBOX_SIGNING_KEY must be an Ed25519 private key (base64 PKCS#8 DER; pnpm sandbox:keys)");
  }
  if (problems.length || !url || !signingKey) return { config: null, problems };
  return { config: { kind: "remote", url: url.toString(), signingKey, caFile: env.SANDBOX_CA_FILE || undefined }, problems };
}

export interface HostConfig {
  verifyKey: KeyObject;
  port: number;
  concurrency: number;
  runtime?: string;
  tls?: { certFile: string; keyFile: string };
}

/**
 * The sandbox host holds no secrets in its environment: only the worker's
 * public key and the paths of its TLS files. A deployed host must serve
 * HTTPS; the gVisor check is separate (sandboxProblems in ./runner).
 */
export function hostConfig(env: Source): { config: HostConfig | null; problems: string[] } {
  const deployed = !!env.DEPLOY_ENV;
  const problems: string[] = [];
  let verifyKey: KeyObject | null = null;
  try {
    verifyKey = publicKeyFrom(env.SANDBOX_VERIFY_KEY ?? "");
  } catch {
    problems.push("SANDBOX_VERIFY_KEY must be an Ed25519 public key (base64 SPKI DER; pnpm sandbox:keys)");
  }
  const port = positiveInt(env.SANDBOX_PORT, 8443);
  const concurrency = positiveInt(env.SANDBOX_CONCURRENCY, 2);
  const certFile = env.SANDBOX_TLS_CERT_FILE || undefined;
  const keyFile = env.SANDBOX_TLS_KEY_FILE || undefined;
  if (!!certFile !== !!keyFile) problems.push("SANDBOX_TLS_CERT_FILE and SANDBOX_TLS_KEY_FILE must be set together");
  if (deployed && !(certFile && keyFile)) problems.push("SANDBOX_TLS_CERT_FILE and SANDBOX_TLS_KEY_FILE must be set on a deployed host");
  for (const name of SECRETS) if (env[name]) problems.push(`${name} must not be in the sandbox host's environment`);
  if (problems.length || !verifyKey) return { config: null, problems };
  return {
    config: { verifyKey, port, concurrency, runtime: env.SANDBOX_RUNTIME || undefined, tls: certFile && keyFile ? { certFile, keyFile } : undefined },
    problems,
  };
}

/** Settings that would give the sandbox host something worth stealing. It refuses to start with any of them. */
const SECRETS = ["DATABASE_URL", "DATABASE_OWNER_URL", "AUTH_SECRET", "POOLING_KEY", "EMAIL_SERVER", "SANDBOX_SIGNING_KEY"];

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value && Number.isInteger(n) && n > 0 ? n : fallback;
}
