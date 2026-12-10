/**
 * Logging that never carries personal data (ADR 011).
 *
 * A log line is an event name plus a few fields: IDs, counts, durations,
 * flags. Strings are passed through redact(), which removes email
 * addresses, anything that looks like a secret or link token, and the
 * values Postgres quotes in its error details. Errors are logged as their
 * name, a redacted and shortened message, and the stack's file lines;
 * never their data, never candidate code, never request bodies.
 *
 * Stack frames skip the token rule, which would otherwise hide every long
 * file path. They are written by the runtime from the code, not from data:
 * the message line is dropped, paths are made relative to the app's
 * folder, and emails are still removed.
 *
 * Logs go to stdout as one JSON object per line, for the log service.
 */

type Field = string | number | boolean | null | undefined;

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
// Tokens, secrets and keys: long runs of base64/base64url/hex characters.
// UUIDs (8-4-4-4-12) are IDs and are kept.
const TOKEN = /[A-Za-z0-9_+/=-]{32,}/g;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Postgres error details: Key (email)=(someone@example.com) already exists.
const PG_DETAIL = /=\([^)]*\)/g;
const MAX_MESSAGE = 300;

export function redact(text: string): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(PG_DETAIL, "=([value])")
    .replace(TOKEN, (m) => (UUID.test(m) ? m : "[redacted]"));
}

function clean(fields: Record<string, Field>): Record<string, Field> {
  const out: Record<string, Field> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = typeof v === "string" ? redact(v).slice(0, MAX_MESSAGE) : v;
  return out;
}

export function logEvent(event: string, fields: Record<string, Field> = {}): void {
  console.log(JSON.stringify({ level: "info", event, at: new Date().toISOString(), ...clean(fields) }));
}

export function logWarn(event: string, fields: Record<string, Field> = {}): void {
  console.warn(JSON.stringify({ level: "warn", event, at: new Date().toISOString(), ...clean(fields) }));
}

/** Describes an error without its data. Follows `cause` one level (Drizzle wraps Postgres errors). */
export function describeError(err: unknown): Record<string, Field> {
  if (!(err instanceof Error)) return { error: "non-error thrown" };
  const cause = err.cause instanceof Error ? err.cause : null;
  // Drizzle's own message repeats the query and its parameters: use the cause's.
  const message = cause ? cause.message : err.message.startsWith("Failed query") ? "query failed" : err.message;
  const root = `${process.cwd()}/`;
  const frames = (err.stack ?? "")
    .split("\n")
    .filter((l) => l.trim().startsWith("at "))
    .slice(0, 5)
    .map((l) => l.trim().replaceAll("file://", "").replaceAll(root, "").replace(EMAIL, "[email]"))
    .join(" | ")
    .slice(0, MAX_MESSAGE * 2);
  return { errorName: (cause ?? err).name, errorMessage: redact(message).slice(0, MAX_MESSAGE), stack: frames };
}

export function logError(event: string, err: unknown, fields: Record<string, Field> = {}): void {
  // describeError's fields are already cleaned; the stack must not be redacted again.
  console.error(JSON.stringify({ level: "error", event, at: new Date().toISOString(), ...clean(fields), ...describeError(err) }));
}
