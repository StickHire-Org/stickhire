import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { KeyObject } from "node:crypto";
import { logError, logEvent, logWarn } from "@/lib/log";
import {
  HEADERS,
  HEALTH_PATH,
  MAX_CLOCK_SKEW_MS,
  MAX_REQUEST_BYTES,
  RUN_PATH,
  runRequest,
  verifyRequest,
} from "@/lib/sandbox/remote-protocol";
import type { SandboxInput, SandboxResult } from "@/lib/sandbox/runner";

/**
 * The sandbox host's HTTP server (ADR 012). It does one thing: run code
 * it is sent, in the Docker sandbox, and return the result.
 *
 * - Only requests signed by the worker's key are run. The host holds the
 *   public key only.
 * - A request more than a minute old, or a nonce seen before, is refused,
 *   so a captured request cannot be replayed.
 * - At most `concurrency` runs at once; beyond that it answers 503 and the
 *   worker puts the run back in the queue.
 * - It never logs code or output: only the language, status and duration.
 */

export interface SandboxHostOptions {
  verifyKey: KeyObject;
  run: (input: SandboxInput) => Promise<SandboxResult>;
  concurrency: number;
  /** PEM certificate and key. Without them the server speaks plain HTTP (local development and tests only). */
  tls?: { cert: string | Buffer; key: string | Buffer };
  now?: () => number;
}

export function createSandboxHost(options: SandboxHostOptions): Server {
  const now = options.now ?? Date.now;
  const seenNonces = new Map<string, number>();
  let running = 0;

  function rememberNonce(nonce: string, at: number): boolean {
    for (const [n, expires] of seenNonces) if (expires < at) seenNonces.delete(n);
    if (seenNonces.has(nonce)) return false;
    seenNonces.set(nonce, at + 2 * MAX_CLOCK_SKEW_MS);
    return true;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.method === "GET" && req.url === HEALTH_PATH) return send(res, 200, { ok: true });
    if (req.method !== "POST" || req.url !== RUN_PATH) return send(res, 404, { error: "Not found" });

    const body = await readBody(req);
    if (body === null) return send(res, 413, { error: "Too large" });

    const timestamp = header(req, HEADERS.timestamp);
    const nonce = header(req, HEADERS.nonce);
    const signature = header(req, HEADERS.signature);
    const at = now();
    if (
      !timestamp ||
      !nonce ||
      !signature ||
      !/^\d{1,15}$/.test(timestamp) ||
      !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) ||
      Math.abs(at - Number(timestamp)) > MAX_CLOCK_SKEW_MS ||
      !verifyRequest(options.verifyKey, timestamp, nonce, body, signature)
    ) {
      logWarn("sandbox_host.refused", { reason: "signature" });
      return send(res, 401, { error: "Unauthorized" });
    }
    // Checked after the signature, so unsigned requests cannot fill the nonce list.
    if (!rememberNonce(nonce, at)) {
      logWarn("sandbox_host.refused", { reason: "replay" });
      return send(res, 401, { error: "Unauthorized" });
    }

    let input;
    try {
      input = runRequest.parse(JSON.parse(body));
    } catch {
      return send(res, 400, { error: "Invalid request" });
    }

    if (running >= options.concurrency) {
      res.setHeader("retry-after", "2");
      return send(res, 503, { error: "Busy" });
    }
    running += 1;
    try {
      const result = await options.run(input);
      logEvent("sandbox_host.run", { language: input.language, hidden: input.hidden, status: result.status, durationMs: result.durationMs });
      return send(res, 200, result);
    } finally {
      running -= 1;
    }
  }

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((err) => {
      logError("sandbox_host.failed", err);
      if (!res.headersSent) send(res, 500, { error: "Sandbox failure" });
    });
  };
  const server = options.tls
    ? createHttpsServer({ cert: options.tls.cert, key: options.tls.key, minVersion: "TLSv1.2" }, listener)
    : createHttpServer(listener);
  // Runs take at most a few tens of seconds; slow or idle clients are cut off.
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  return server;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === "string" ? v : undefined;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** The body as text, or null if it is over the size cap (the rest is not read). */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_REQUEST_BYTES) {
      req.resume();
      return resolve(null);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) over = true;
      else if (!over) chunks.push(chunk);
    });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
