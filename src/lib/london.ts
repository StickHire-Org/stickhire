/**
 * Dates and deadlines in StickHire use UK time (Europe/London), so a
 * placement that starts on 3 March has its 30-day check on 2 April
 * whatever the server's clock or the season (GMT or BST).
 *
 * Calendar dates (a placement's start, a checkpoint's due date) are kept
 * as "YYYY-MM-DD" strings and Postgres `date` columns: a date, not an
 * instant, so there is no time zone to get wrong. Instants (when an email
 * was sent, when a report was viewed) are shown in London time.
 */

export const TIME_ZONE = "Europe/London";

const isoDate = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const longDate = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

/** Today's date in London, as YYYY-MM-DD. */
export function londonToday(now = new Date()): string {
  return isoDate.format(now);
}

/** A YYYY-MM-DD date plus n calendar days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from one YYYY-MM-DD date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** "3 March 2027" for a YYYY-MM-DD date. */
export function formatDay(date: string): string {
  return longDate.format(new Date(`${date}T00:00:00Z`));
}

/** "10 Dec 2026, 14:05 GMT" for an instant, in London time. */
export function formatDateTime(d: Date): string {
  return dateTime.format(d);
}

export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
