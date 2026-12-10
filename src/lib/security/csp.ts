/**
 * The Content-Security-Policy (ADR 011).
 *
 * App pages (staff, candidate and outcome pages) get a strict policy with
 * a fresh nonce per request: only scripts and styles carrying the nonce,
 * or loaded by them, may run. The marketing pages are built statically,
 * so they cannot carry a nonce; they get a looser policy that allows
 * inline scripts and styles but nothing from another site.
 *
 * CSP_MODE=report-only (the default) sends Content-Security-Policy-
 * Report-Only, so violations are reported to /api/csp-report but nothing
 * is blocked. Once the reports are clean, set CSP_MODE=enforce.
 */

export const MARKETING_PATHS = new Set(["/", "/how-it-works", "/contact"]);
export const REPORT_PATH = "/api/csp-report";

export type CspMode = "report-only" | "enforce";

export function cspMode(value = process.env.CSP_MODE): CspMode {
  return value === "enforce" ? "enforce" : "report-only";
}

export function headerName(mode: CspMode) {
  return mode === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only";
}

interface Options {
  nonce: string | null;
  dev: boolean;
  https: boolean;
}

export function buildCsp({ nonce, dev, https }: Options): string {
  const evalInDev = dev ? " 'unsafe-eval'" : "";
  const script = nonce ? `'self' 'nonce-${nonce}' 'strict-dynamic'${evalInDev}` : `'self' 'unsafe-inline'${evalInDev}`;
  const style = nonce ? `'self' 'nonce-${nonce}'` : `'self' 'unsafe-inline'`;
  return [
    "default-src 'self'",
    `script-src ${script}`,
    `style-src ${style}`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
    `report-uri ${REPORT_PATH}`,
    "report-to csp",
  ].join("; ");
}

/** HSTS: starts short (5 minutes) and is raised in steps (docs/ops/runbook.md). */
export function hstsHeader(maxAge = process.env.HSTS_MAX_AGE): string {
  return `max-age=${/^\d+$/.test(maxAge ?? "") ? maxAge : "300"}`;
}
