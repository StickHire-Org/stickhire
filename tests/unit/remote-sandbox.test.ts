import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hostConfig, workerSandbox } from "@/lib/sandbox/remote-config";

/** Start-up rules for the remote sandbox (ADR 012). */

const pair = generateKeyPairSync("ed25519");
const SIGNING = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const VERIFY = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");

describe("the worker's sandbox", () => {
  it("uses local Docker when no sandbox host is set, locally only", () => {
    expect(workerSandbox({}).config).toEqual({ kind: "local", runtime: undefined });
    const deployed = workerSandbox({ DEPLOY_ENV: "production", SANDBOX_RUNTIME: "runsc" });
    expect(deployed.config).toBeNull();
    expect(deployed.problems.join()).toMatch(/SANDBOX_URL must be set/);
  });

  it("on a deployed worker, needs https, the private CA and an Ed25519 signing key", () => {
    const ok = workerSandbox({ DEPLOY_ENV: "production", SANDBOX_URL: "https://sandbox.internal:8443", SANDBOX_CA_FILE: "/etc/ca.crt", SANDBOX_SIGNING_KEY: SIGNING });
    expect(ok.problems).toEqual([]);
    expect(ok.config).toMatchObject({ kind: "remote", url: "https://sandbox.internal:8443/", caFile: "/etc/ca.crt" });

    const bad = workerSandbox({ DEPLOY_ENV: "staging", SANDBOX_URL: "http://sandbox.internal", SANDBOX_SIGNING_KEY: rsa });
    expect(bad.problems).toEqual([
      "SANDBOX_URL must use https on a deployed worker",
      "SANDBOX_CA_FILE must name the private CA certificate on a deployed worker",
      "SANDBOX_SIGNING_KEY must be an Ed25519 private key (base64 PKCS#8 DER; pnpm sandbox:keys)",
    ]);
    // Values are never repeated in the messages.
    expect(bad.problems.join()).not.toContain(rsa.slice(0, 20));
  });

  it("allows plain http without a CA locally, for development and tests", () => {
    expect(workerSandbox({ SANDBOX_URL: "http://127.0.0.1:8443", SANDBOX_SIGNING_KEY: SIGNING }).problems).toEqual([]);
  });
});

describe("the sandbox host's settings", () => {
  it("needs only the public key locally", () => {
    const { config, problems } = hostConfig({ SANDBOX_VERIFY_KEY: VERIFY });
    expect(problems).toEqual([]);
    expect(config).toMatchObject({ port: 8443, concurrency: 2, tls: undefined });
  });

  it("refuses to start with any secret in its environment", () => {
    const { problems } = hostConfig({ SANDBOX_VERIFY_KEY: VERIFY, DATABASE_URL: "postgres://x", AUTH_SECRET: "s", SANDBOX_SIGNING_KEY: SIGNING });
    expect(problems).toEqual([
      "DATABASE_URL must not be in the sandbox host's environment",
      "AUTH_SECRET must not be in the sandbox host's environment",
      "SANDBOX_SIGNING_KEY must not be in the sandbox host's environment",
    ]);
  });

  it("on a deployed host, needs its TLS files; a private key is refused as the verify key", () => {
    expect(hostConfig({ DEPLOY_ENV: "production", SANDBOX_VERIFY_KEY: VERIFY }).problems).toEqual([
      "SANDBOX_TLS_CERT_FILE and SANDBOX_TLS_KEY_FILE must be set on a deployed host",
    ]);
    expect(
      hostConfig({ DEPLOY_ENV: "production", SANDBOX_VERIFY_KEY: VERIFY, SANDBOX_TLS_CERT_FILE: "/c", SANDBOX_TLS_KEY_FILE: "/k" }).config?.tls,
    ).toEqual({ certFile: "/c", keyFile: "/k" });
    expect(hostConfig({ SANDBOX_VERIFY_KEY: SIGNING }).problems.join()).toMatch(/SANDBOX_VERIFY_KEY must be an Ed25519 public key/);
  });
});
