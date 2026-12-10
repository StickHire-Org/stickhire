/**
 * The sandbox host: `pnpm sandbox:serve` (ADR 012).
 *
 * Runs on its own machine in production, with no database route, no
 * outbound network and no secrets in its environment. It reads only:
 *
 *   SANDBOX_VERIFY_KEY      the worker's public key (not a secret)
 *   SANDBOX_TLS_CERT_FILE   its certificate, from the private CA
 *   SANDBOX_TLS_KEY_FILE    its TLS key: a root-owned file, never in the
 *                           environment; it unlocks only posing as the host
 *   SANDBOX_PORT            default 8443
 *   SANDBOX_CONCURRENCY     runs at once, default 2
 *   SANDBOX_RUNTIME         runsc (gVisor), required when DEPLOY_ENV is set
 *   DEPLOY_ENV              staging or production
 *
 * It refuses to start if a secret such as DATABASE_URL is in its
 * environment, if gVisor is missing on a deployed host, or if a pinned
 * image is not already on the machine on a deployed host (it has no
 * network to pull one).
 */
import { readFileSync } from "node:fs";
import { logError, logEvent } from "@/lib/log";
import { hostConfig } from "@/lib/sandbox/remote-config";
import { dockerRuntimes, missingImages, pullImages, runInSandbox, sandboxProblems } from "@/lib/sandbox/runner";
import { createSandboxHost } from "./server";

async function main() {
  const deployEnv = process.env.DEPLOY_ENV || undefined;
  const { config, problems } = hostConfig(process.env);
  if (config) problems.push(...sandboxProblems(deployEnv, config.runtime, await dockerRuntimes()));
  if (!config || problems.length) throw new Error(`Unsafe sandbox host: ${problems.join("; ")}`);

  const missing = await missingImages();
  if (missing.length && deployEnv) throw new Error(`Sandbox images missing (pull them at deploy time): ${missing.join(", ")}`);
  if (missing.length) await pullImages();

  const server = createSandboxHost({
    verifyKey: config.verifyKey,
    concurrency: config.concurrency,
    run: (input) => runInSandbox(input, { runtime: config.runtime }),
    tls: config.tls ? { cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile) } : undefined,
  });
  server.listen(config.port, () => {
    logEvent("sandbox_host.ready", { port: config.port, tls: !!config.tls, concurrency: config.concurrency, runtime: config.runtime ?? "default" });
    // Plain line for process managers (and the end-to-end tests) to wait on.
    console.log("Sandbox host ready");
  });

  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logError("sandbox_host.stopped", err);
  process.exit(1);
});
