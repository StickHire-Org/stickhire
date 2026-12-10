import { NextResponse } from "next/server";
import { logWarn } from "@/lib/log";
import { allowRequest } from "@/lib/request-limits";

const MAX_BYTES = 16 * 1024;

/** A page path with any link token replaced, so tokens never reach the logs. */
function safePath(uri: unknown): string {
  try {
    const path = new URL(String(uri)).pathname;
    return path.replace(/^\/(a|o)\/[^/]+/, "/$1/[token]");
  } catch {
    return "unknown";
  }
}

/** Where a blocked resource came from: its origin, or a keyword such as "inline". Never the full address. */
function safeSource(uri: unknown): string {
  const s = String(uri ?? "");
  if (!s.includes(":") || /^(inline|eval|data|blob)$/.test(s)) return s.slice(0, 20) || "unknown";
  try {
    return new URL(s).origin;
  } catch {
    return s.split(":")[0]!.slice(0, 20);
  }
}

/**
 * Receives Content-Security-Policy violation reports (both the old
 * report-uri format and the Reporting API format) and logs a summary:
 * the directive, where the blocked resource came from, and the page's
 * path with tokens removed. Nothing else from the report is kept.
 */
export async function POST(req: Request) {
  if (!(await allowRequest("cspReportIp"))) return new NextResponse(null, { status: 429 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return new NextResponse(null, { status: 413 });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const reports: Record<string, unknown>[] = Array.isArray(parsed)
    ? parsed.map((r) => (r as { body?: Record<string, unknown> }).body ?? {})
    : [((parsed as Record<string, unknown>)["csp-report"] as Record<string, unknown>) ?? {}];
  for (const r of reports.slice(0, 10)) {
    logWarn("csp.violation", {
      directive: String(r["effectiveDirective"] ?? r["effective-directive"] ?? r["violated-directive"] ?? "unknown").slice(0, 40),
      blocked: safeSource(r["blockedURL"] ?? r["blocked-uri"]),
      page: safePath(r["documentURL"] ?? r["document-uri"]),
      disposition: String(r["disposition"] ?? "").slice(0, 12),
    });
  }
  return new NextResponse(null, { status: 204 });
}
