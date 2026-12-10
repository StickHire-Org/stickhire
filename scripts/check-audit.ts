/**
 * Fails CI when a dependency has a high or critical advisory, unless an
 * exception is listed in security/audit-exceptions.json with:
 *   { "id": "GHSA-xxxx-xxxx-xxxx", "reason": "why it is safe for now", "expires": "YYYY-MM-DD" }
 * An exception without a reason or expiry, or past its expiry, fails too.
 * Exceptions may last at most 90 days. Usage: pnpm audit:check
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { z } from "zod";

const MAX_EXCEPTION_DAYS = 90;
const BLOCKING = new Set(["high", "critical"]);

const exceptionSchema = z.array(
  z.object({
    id: z.string().regex(/^GHSA-[\w-]+$/, "id must be a GHSA advisory ID"),
    reason: z.string().trim().min(20, "reason must explain why the exception is safe (20+ characters)"),
    expires: z.iso.date("expires must be a YYYY-MM-DD date"),
  }),
);

type Advisory = { github_advisory_id: string; severity: string; module_name: string; title: string; url: string };

export function evaluate(advisories: Advisory[], exceptionsJson: unknown, today: string) {
  const problems: string[] = [];
  const parsed = exceptionSchema.safeParse(exceptionsJson);
  if (!parsed.success) return [`audit-exceptions.json is invalid: ${parsed.error.issues.map((i) => i.message).join("; ")}`];
  const limit = new Date(`${today}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() + MAX_EXCEPTION_DAYS);
  const active = new Map<string, string>();
  for (const e of parsed.data) {
    if (e.expires < today) problems.push(`Exception ${e.id} expired on ${e.expires}. Fix the dependency or renew it with a new reason.`);
    else if (e.expires > limit.toISOString().slice(0, 10)) problems.push(`Exception ${e.id} lasts longer than ${MAX_EXCEPTION_DAYS} days.`);
    else active.set(e.id, e.reason);
  }
  for (const a of advisories) {
    if (!BLOCKING.has(a.severity)) continue;
    if (active.has(a.github_advisory_id)) continue;
    problems.push(`${a.severity}: ${a.module_name} ${a.github_advisory_id} ${a.title} (${a.url})`);
  }
  return problems;
}

function main() {
  let raw: string;
  try {
    raw = execFileSync("pnpm", ["audit", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    // pnpm audit exits non-zero when it finds anything; the JSON is still on stdout.
    raw = (err as { stdout?: string }).stdout ?? "";
  }
  const report = JSON.parse(raw) as { advisories?: Record<string, Advisory> };
  const exceptions = JSON.parse(readFileSync("security/audit-exceptions.json", "utf8"));
  const problems = evaluate(Object.values(report.advisories ?? {}), exceptions, new Date().toISOString().slice(0, 10));
  if (problems.length) {
    console.error(`Dependency audit failed:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log("Dependency audit: no high or critical advisories without a valid exception.");
}

if (process.argv[1]?.endsWith("check-audit.ts")) main();
