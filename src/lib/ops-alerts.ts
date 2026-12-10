import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { opsAlerts } from "@/db/schema";
import { logEvent, logWarn } from "./log";
import { formatDateTime } from "./london";
import type { Mailer } from "./outcomes";

/**
 * Alerts for sandbox outages (ADR 013). The worker calls checkSandbox()
 * every minute. Each alert:
 *
 * - fires once its condition has held for its delay (so a blip sends nothing);
 * - emails OPS_ALERT_EMAIL when it fires, every hour while it lasts, and
 *   once when it clears;
 * - is logged as ops_alert.firing / ops_alert.resolved either way.
 *
 * State lives in ops_alerts and each email is sent inside the transaction
 * that records it, with the row locked, so two workers never send the
 * same email twice.
 *
 * Emails hold counts and times only: no candidate, agency, run or code.
 */

export type AlertKind = "sandbox_host_down" | "run_queue_stuck";

/** How long the condition must hold before the alert fires. */
export const ALERT_DELAY_MS: Record<AlertKind, number> = {
  sandbox_host_down: 2 * 60_000,
  // The condition already includes a five-minute wait.
  run_queue_stuck: 0,
};
/** A run waiting longer than this means the queue is stuck. */
export const QUEUE_STUCK_SECONDS = 5 * 60;
export const REMIND_EVERY_MS = 60 * 60_000;

const TITLES: Record<AlertKind, string> = {
  sandbox_host_down: "Sandbox host is not answering",
  run_queue_stuck: "Candidate test runs are stuck in the queue",
};

export interface SandboxCheckOptions {
  /** Health check of the sandbox host, or null when the worker runs Docker itself. */
  probe: (() => Promise<boolean>) | null;
  /** Null: alerts are logged only (local development). */
  mailer: Mailer | null;
  to: string | null;
  now?: Date;
}

export type AlertNotice = { kind: AlertKind; event: "firing" | "reminder" | "resolved" };

export async function checkSandbox(database: Db, options: SandboxCheckOptions): Promise<AlertNotice[]> {
  const now = options.now ?? new Date();
  const hostUp = options.probe ? await options.probe() : true;
  const stats = await database.execute<{ queued: number; oldest_wait_seconds: number }>(sql`select * from run_queue_stats(${now})`);
  const { queued, oldest_wait_seconds: oldestWait } = stats.rows[0] ?? { queued: 0, oldest_wait_seconds: 0 };
  // Heartbeat: a log alarm fires if this line stops (the worker itself is down).
  logEvent("sandbox_watch.checked", { hostUp, queued, oldestWaitSeconds: oldestWait });

  const facts = [`Runs waiting: ${queued}.`, `Longest wait: ${Math.round(oldestWait / 60)} minute(s).`];
  const conditions: [AlertKind, boolean][] = [
    ["sandbox_host_down", !hostUp],
    ["run_queue_stuck", oldestWait > QUEUE_STUCK_SECONDS],
  ];
  const notices: AlertNotice[] = [];
  for (const [kind, failing] of conditions) {
    const notice = await step(database, kind, failing, now, facts, options);
    if (notice) notices.push(notice);
  }
  return notices;
}

async function step(database: Db, kind: AlertKind, failing: boolean, now: Date, facts: string[], options: SandboxCheckOptions) {
  return database.transaction(async (tx) => {
    await tx.insert(opsAlerts).values({ kind }).onConflictDoNothing();
    const [row] = await tx.select().from(opsAlerts).where(eq(opsAlerts.kind, kind)).for("update");
    const { firingSince, notifiedAt } = row!;
    const alerted = !!(firingSince && notifiedAt && notifiedAt >= firingSince);

    let event: AlertNotice["event"] | null = null;
    if (failing) {
      if (!firingSince) {
        await tx.update(opsAlerts).set({ firingSince: now }).where(eq(opsAlerts.kind, kind));
        if (ALERT_DELAY_MS[kind] > 0) return null;
      }
      const since = firingSince ?? now;
      if (!alerted && now.getTime() - since.getTime() >= ALERT_DELAY_MS[kind]) event = "firing";
      else if (alerted && now.getTime() - notifiedAt!.getTime() >= REMIND_EVERY_MS) event = "reminder";
      if (!event) return null;
      await tx.update(opsAlerts).set({ notifiedAt: now }).where(eq(opsAlerts.kind, kind));
      await notify(kind, event, since, now, facts, options);
    } else if (firingSince) {
      await tx.update(opsAlerts).set({ firingSince: null }).where(eq(opsAlerts.kind, kind));
      if (!alerted) return null; // It cleared before anyone was told.
      event = "resolved";
      await notify(kind, event, firingSince, now, facts, options);
    }
    return event ? { kind, event } : null;
  });
}

async function notify(kind: AlertKind, event: AlertNotice["event"], since: Date, now: Date, facts: string[], options: SandboxCheckOptions) {
  const minutes = Math.round((now.getTime() - since.getTime()) / 60_000);
  if (event === "resolved") logEvent("ops_alert.resolved", { kind, minutes });
  else logWarn("ops_alert.firing", { kind, minutes, reminder: event === "reminder" });
  if (!options.mailer || !options.to) return;

  const subject =
    event === "resolved" ? `[StickHire] Resolved: ${TITLES[kind]}` : `[StickHire] ${event === "reminder" ? "Still: " : ""}${TITLES[kind]}`;
  const lines =
    event === "resolved"
      ? [`${TITLES[kind]}: resolved at ${formatDateTime(now)} (London), after about ${minutes} minute(s).`, "", ...facts]
      : [
          `${TITLES[kind]} since ${formatDateTime(since)} (London), about ${minutes} minute(s).`,
          "",
          ...facts,
          "",
          "Candidates' runs wait in the queue meanwhile; nothing is lost.",
          "See docs/ops/runbook.md, section 7.",
        ];
  await options.mailer({ to: options.to, subject, text: lines.join("\n") });
}
