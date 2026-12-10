import { asc, eq } from "drizzle-orm";
import type { Tx } from "@/db/agency-scope";
import {
  assessments,
  assessmentSessions,
  assistantMessages,
  integrityFlags,
  sessionFeatures,
  taskTemplateVersions,
  telemetryEvents,
  workFiles,
} from "@/db/schema";
import { computeFeatures, type HiddenTestsResult, RULES_VERSION } from "./features";
import { raiseFlags } from "./flags";

/**
 * Works out and stores a finished session's features and flags. Called
 * once the hidden tests finish (by the worker), or when the session ends
 * if the task has no hidden tests. Runs inside the agency's context.
 *
 * Safe to call twice: a session keeps its first result for this rules
 * version, so a retried job cannot change a report someone has seen.
 */
export async function storeSessionFeatures(tx: Tx, sessionId: string, agencyId: string, hidden: HiddenTestsResult) {
  const [row] = await tx
    .select({ session: assessmentSessions, task: taskTemplateVersions })
    .from(assessmentSessions)
    .innerJoin(assessments, eq(assessments.id, assessmentSessions.assessmentId))
    .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.id, assessments.templateVersionId))
    .where(eq(assessmentSessions.sessionId, sessionId));
  if (!row?.session.endedAt) return;

  const events = await tx
    .select({
      eventTime: telemetryEvents.eventTime,
      eventType: telemetryEvents.eventType,
      keyCategory: telemetryEvents.keyCategory,
      flightMs: telemetryEvents.flightMs,
      payloadSize: telemetryEvents.payloadSize,
      area: telemetryEvents.area,
      focusState: telemetryEvents.focusState,
      assistantAction: telemetryEvents.assistantAction,
    })
    .from(telemetryEvents)
    .where(eq(telemetryEvents.sessionId, sessionId));
  const messages = await tx
    .select({ sender: assistantMessages.sender, content: assistantMessages.content })
    .from(assistantMessages)
    .where(eq(assistantMessages.sessionId, sessionId))
    .orderBy(asc(assistantMessages.createdAt));
  const files = await tx.select().from(workFiles).where(eq(workFiles.sessionId, sessionId));

  const features = computeFeatures({
    timingSignalsEnabled: row.session.timingSignalsEnabled,
    assistantEnabled: row.task.assistantEnabled,
    endedAt: row.session.endedAt,
    events,
    assistantMessages: messages,
    starterCode: row.task.starterCode,
    finalSolution: files.find((f) => f.file === "solution")?.content ?? "",
    hiddenTests: hidden,
  });

  await tx
    .insert(sessionFeatures)
    .values({ sessionId, agencyId, rulesVersion: RULES_VERSION, features })
    .onConflictDoNothing();
  const flags = raiseFlags(features);
  if (flags.length > 0) {
    await tx
      .insert(integrityFlags)
      .values(flags.map((f) => ({ sessionId, agencyId, rule: f.rule, rulesVersion: RULES_VERSION, evidence: f.evidence })))
      .onConflictDoNothing();
  }
}
