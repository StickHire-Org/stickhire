import { randomBytes, type KeyObject } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { HEADERS, HEALTH_PATH, RUN_PATH, runResponse, signRequest, type RunRequest } from "./remote-protocol";
import type { SandboxInput, SandboxResult } from "./runner";

/**
 * The worker's side of the remote sandbox (ADR 012): sends one run to the
 * sandbox host and returns its result. It plugs into the `Runner` seam in
 * src/jobs/handlers.ts.
 *
 * The host is reached over HTTPS, and its certificate is checked against
 * the private CA in `ca`. Plain HTTP is only for local development and
 * tests (a deployed worker refuses to start with it).
 */

/**
 * The run never reached the sandbox: the host was down, busy, or refused
 * the signature or certificate. The worker puts the run back in the queue
 * without using an attempt; nothing about the candidate's code is implied.
 */
export class SandboxUnavailable extends Error {
  constructor(reason: string) {
    super(`Sandbox host unavailable: ${reason}`);
    this.name = "SandboxUnavailable";
  }
}

export interface RemoteRunnerOptions {
  url: string;
  signingKey: KeyObject;
  /** PEM of the private CA that signed the host's certificate. */
  ca?: string | Buffer;
  /** Longer than the sandbox's own 15-second limit plus container start-up. */
  timeoutMs?: number;
}

export function remoteRunner(options: RemoteRunnerOptions): (input: SandboxInput) => Promise<SandboxResult> {
  const target = new URL(RUN_PATH, options.url);
  const timeoutMs = options.timeoutMs ?? 60_000;

  return async (input) => {
    const payload: RunRequest = { language: input.language, solution: input.solution, tests: input.tests, hidden: input.hidden ?? false };
    const body = JSON.stringify(payload);
    const timestamp = String(Date.now());
    const nonce = randomBytes(18).toString("base64url");
    const headers = {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      [HEADERS.timestamp]: timestamp,
      [HEADERS.nonce]: nonce,
      [HEADERS.signature]: signRequest(options.signingKey, timestamp, nonce, body),
    };

    const { status, text } = await post(target, headers, body, options.ca, timeoutMs);
    // Down, busy or refusing us: the code never ran.
    if (status === 503) throw new SandboxUnavailable("busy");
    if (status === 401 || status === 403) throw new SandboxUnavailable("signature refused (check the key pair)");
    if (status !== 200) throw new Error(`Sandbox host answered ${status}`);
    let parsed;
    try {
      parsed = runResponse.parse(JSON.parse(text));
    } catch {
      throw new Error("Sandbox host sent an invalid result");
    }
    return parsed;
  };
}

function post(url: URL, headers: Record<string, string>, body: string, ca: string | Buffer | undefined, timeoutMs: number) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, { method: "POST", headers, ...(url.protocol === "https:" ? { ca, minVersion: "TLSv1.2" as const } : {}) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size <= 256 * 1024) chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    // Once connected, a run that takes too long is a real failure (the
    // host's own limit is 15 seconds), not an outage: it uses an attempt.
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Sandbox host did not answer in time")));
    req.on("error", (err: NodeJS.ErrnoException) => {
      // Could not connect, or the certificate did not check out: never ran.
      // A reset after connecting is not in the list: the code may have run.
      if (err.code && CONNECT_ERRORS.has(err.code)) reject(new SandboxUnavailable(err.code));
      else reject(err);
    });
    req.end(body);
  });
}

const CONNECT_ERRORS = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/**
 * Whether the sandbox host answers its health check, over the same TLS
 * check as runs. Never throws: any failure is "not healthy".
 */
export function sandboxHealthy(url: string, ca?: string | Buffer, timeoutMs = 5_000): Promise<boolean> {
  return new Promise((resolve) => {
    const target = new URL(HEALTH_PATH, url);
    const get = target.protocol === "https:" ? httpsRequest : httpRequest;
    const req = get(target, { method: "GET", ...(target.protocol === "https:" ? { ca, minVersion: "TLSv1.2" as const } : {}) }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode === 200));
      res.on("error", () => resolve(false));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(false));
    req.end();
  });
}
