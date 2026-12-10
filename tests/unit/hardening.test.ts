import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/env";
import { describeError, logError, logEvent, redact } from "@/lib/log";
import { clientIp } from "@/lib/rate-limit";
import { runsPerAgency } from "@/jobs/handlers";
import { sandboxProblems } from "@/lib/sandbox/runner";
import { buildCsp, cspMode, headerName, hstsHeader } from "@/lib/security/csp";
import { evaluate } from "../../scripts/check-audit";

/** Phase 7 hardening (ADR 011). */

const deployed = {
  DATABASE_URL: "postgres://u:p@db.internal:5432/stickhire?sslmode=verify-full",
  AUTH_SECRET: "s".repeat(40),
  AUTH_URL: "https://app.stickhire.example",
  EMAIL_SERVER: "smtps://user:pass@email-smtp.eu-west-2.amazonaws.com:465",
  EMAIL_FROM: "StickHire <no-reply@stickhire.example>",
  DEPLOY_ENV: "production",
  TRUSTED_IP_HEADER: "x-forwarded-for",
};

describe("start-up checks on a deployed server", () => {
  it("accepts a safe configuration", () => {
    expect(parseEnv(deployed).DEPLOY_ENV).toBe("production");
  });

  it.each([
    ["AUTH_URL", { AUTH_URL: "http://app.stickhire.example" }, /https/],
    ["DATABASE_URL", { DATABASE_URL: "postgres://u:p@db.internal:5432/stickhire" }, /verify-full/],
    ["EMAIL_SERVER", { EMAIL_SERVER: "smtp://user:pass@mail.example:25" }, /TLS/],
    ["TRUSTED_IP_HEADER", { TRUSTED_IP_HEADER: undefined }, /TRUSTED_IP_HEADER/],
    ["RATE_LIMIT_RELAXED", { RATE_LIMIT_RELAXED: "true" }, /local tests only/],
    ["POOLING_KEY", { POOLING_ENABLED: "true", POOLING_KEY: "c2hvcnQ=" }, /POOLING_KEY/],
  ])("refuses an unsafe %s", (_name, change, message) => {
    expect(() => parseEnv({ ...deployed, ...change })).toThrow(message);
  });

  it("never repeats a secret value in its message", () => {
    const secret = "pa55w0rd-in-the-url";
    try {
      parseEnv({ ...deployed, DATABASE_URL: `postgres://u:${secret}@db.internal/stickhire`, AUTH_SECRET: "short" });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain(secret);
      expect(String(e)).not.toContain("short");
    }
  });

  it("applies none of these rules locally (DEPLOY_ENV unset)", () => {
    expect(() =>
      parseEnv({ ...deployed, DEPLOY_ENV: undefined, AUTH_URL: "http://localhost:3000", TRUSTED_IP_HEADER: undefined }),
    ).not.toThrow();
    // An empty value, as in a copied .env.example, also means local.
    expect(parseEnv({ ...deployed, DEPLOY_ENV: "", AUTH_URL: "http://localhost:3000", TRUSTED_IP_HEADER: undefined }).DEPLOY_ENV).toBeUndefined();
  });
});

describe("client IP", () => {
  const h = (value: string) => new Headers({ "x-forwarded-for": value });

  it("reads only the trusted header, and only the entry the trusted proxy added (the last)", () => {
    expect(clientIp(h("203.0.113.9"), "x-forwarded-for")).toBe("203.0.113.9");
    // The client can send its own X-Forwarded-For; the proxy appends the real address.
    expect(clientIp(h("1.2.3.4, 203.0.113.9"), "x-forwarded-for")).toBe("203.0.113.9");
  });

  it("returns nothing when no trusted header is configured, whatever the request says", () => {
    expect(clientIp(h("1.2.3.4"), undefined)).toBeNull();
    expect(clientIp(new Headers({ "x-real-ip": "1.2.3.4" }), "x-forwarded-for")).toBeNull();
  });
});

describe("logs carry no personal data", () => {
  afterEach(() => vi.restoreAllMocks());

  it("redacts email addresses, tokens and the values in Postgres error details", () => {
    const token = "Zx9_-aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5z";
    const text = redact(`mail candidate@agency.example token ${token} Key (email)=(x@y.example) already exists`);
    expect(text).not.toMatch(/candidate@agency|x@y|Zx9_/);
    expect(text).toContain("[email]");
    expect(text).toContain("=([value])");
    // IDs are kept: they are what the audit log and logs use instead of names.
    expect(redact("session 0b7c2b56-8a1e-4c38-9a77-1f1f7e5e0f11")).toContain("0b7c2b56-8a1e-4c38-9a77-1f1f7e5e0f11");
  });

  it("keeps stack file paths readable, relative to the app's folder, without the message line", () => {
    const err = new Error("token Zx9_-aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5z for someone@agency.example");
    err.stack = [
      `Error: ${err.message}`,
      `    at processNextRun (${process.cwd()}/src/jobs/handlers-with-a-long-file-name.ts:62:20)`,
      `    at file://${process.cwd()}/tests/integration/candidate-session.test.ts:192:15`,
    ].join("\n");
    const d = describeError(err);
    expect(d.stack).toBe(
      "at processNextRun (src/jobs/handlers-with-a-long-file-name.ts:62:20) | at tests/integration/candidate-session.test.ts:192:15",
    );
    expect(d.errorMessage).not.toMatch(/Zx9_|someone@/);
  });

  it("logs an error by name and redacted message, preferring the database's own message over the query", () => {
    const pg = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), { name: "error" });
    const wrapped = new Error("Failed query: insert into users (email) values ($1)\nparams: someone@agency.example", { cause: pg });
    const d = describeError(wrapped);
    expect(d.errorMessage).toBe(pg.message);
    expect(JSON.stringify(d)).not.toContain("someone@agency.example");

    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    logError("test.failed", new Error("could not send to recruiter@agency.example"), { placementId: "p1" });
    logEvent("test.done", { note: "sent to admin@agency.example" });
    expect(lines.join("\n")).not.toMatch(/@agency\.example/);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: "error", event: "test.failed", placementId: "p1" });
  });
});

describe("content security policy and HSTS", () => {
  it("gives app pages a nonce and no inline scripts or styles", () => {
    const csp = buildCsp({ nonce: "abc123", dev: false, https: true });
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).toContain("style-src 'self' 'nonce-abc123'");
    expect(csp).not.toContain("unsafe");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("report-uri /api/csp-report");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("gives the static marketing pages a looser policy that still allows nothing from other sites", () => {
    const csp = buildCsp({ nonce: null, dev: false, https: true });
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).not.toMatch(/https?:\/\//);
  });

  it("starts in report-only mode, and HSTS starts short", () => {
    expect(cspMode(undefined)).toBe("report-only");
    expect(headerName(cspMode(undefined))).toBe("Content-Security-Policy-Report-Only");
    expect(headerName(cspMode("enforce"))).toBe("Content-Security-Policy");
    expect(hstsHeader(undefined)).toBe("max-age=300");
    expect(hstsHeader("86400")).toBe("max-age=86400");
    expect(hstsHeader("1; includeSubDomains")).toBe("max-age=300");
  });
});

describe("production sandbox", () => {
  it("requires gVisor on a deployed server, and plain Docker is fine locally", () => {
    expect(sandboxProblems(undefined, undefined, ["runc"])).toEqual([]);
    expect(sandboxProblems("production", "runsc", ["runc", "runsc"])).toEqual([]);
    expect(sandboxProblems("production", undefined, ["runc"])).toHaveLength(2);
    expect(sandboxProblems("staging", "runsc", ["runc"])).toEqual(["Docker does not have the runsc (gVisor) runtime installed"]);
  });

  it("reads the per-agency run cap as a positive whole number, never 0", () => {
    expect(runsPerAgency(undefined)).toBe(2);
    expect(runsPerAgency("")).toBe(2);
    expect(runsPerAgency("0")).toBe(2);
    expect(runsPerAgency("1.5")).toBe(2);
    expect(runsPerAgency("abc")).toBe(2);
    expect(runsPerAgency("4")).toBe(4);
  });
});

describe("dependency audit exceptions", () => {
  const high = { github_advisory_id: "GHSA-aaaa-bbbb-cccc", severity: "high", module_name: "x", title: "t", url: "u" };
  const today = "2026-12-10";
  const reason = "Not reachable: we never call the affected function.";

  it("fails on a high advisory with no exception, and ignores moderate ones", () => {
    expect(evaluate([high], [], today)).toHaveLength(1);
    expect(evaluate([{ ...high, severity: "moderate" }], [], today)).toEqual([]);
  });

  it("accepts an exception only with a reason and an expiry within 90 days", () => {
    expect(evaluate([high], [{ id: high.github_advisory_id, reason, expires: "2027-01-10" }], today)).toEqual([]);
    expect(evaluate([high], [{ id: high.github_advisory_id, expires: "2027-01-10" }], today)[0]).toMatch(/invalid/);
    expect(evaluate([high], [{ id: high.github_advisory_id, reason }], today)[0]).toMatch(/invalid/);
    expect(evaluate([high], [{ id: high.github_advisory_id, reason: "ok", expires: "2027-01-10" }], today)[0]).toMatch(/invalid/);
    expect(evaluate([high], [{ id: high.github_advisory_id, reason, expires: "2026-12-01" }], today).join()).toMatch(/expired/);
    expect(evaluate([high], [{ id: high.github_advisory_id, reason, expires: "2027-06-01" }], today).join()).toMatch(/longer than 90/);
  });
});
