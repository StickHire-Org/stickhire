import { and, asc, desc, eq, max } from "drizzle-orm";
import { z } from "zod";
import { type Tx, withAgency } from "@/db/agency-scope";
import type { Db } from "@/db/client";
import { LANGUAGES, type Language, type RubricCriterion, SCORED_BY, taskTemplates, taskTemplateVersions } from "@/db/schema";
import { recordAudit } from "./audit";
import type { CurrentUser } from "./current-user";
import { notFound } from "./errors";
import { type AgencyActor, parse, requireAgency, userActor } from "./guards";

/**
 * Task templates. A template's content lives in versions that are never
 * changed once written (the database refuses). Editing writes version n+1,
 * so candidates already assessed on version n keep a fixed task.
 */

const criterion = z.object({
  name: z.string().trim().min(1, "Each criterion needs a name.").max(100),
  description: z.string().trim().max(500).default(""),
  weight: z.coerce.number().int("Weights are whole numbers.").min(1, "Each weight is at least 1.").max(100),
  // Who marks it: the hidden tests (share passed) or a recruiter (0 to 4).
  scoredBy: z.enum(SCORED_BY, "Choose who marks each criterion.").default("recruiter"),
});

/**
 * A transparent rubric: up to 10 named criteria whose weights add up to
 * 100, so each weight reads as a percentage of the work score.
 */
export const rubricSchema = z
  .array(criterion)
  .min(1, "Add at least one rubric criterion.")
  .max(10, "Use at most 10 rubric criteria.")
  .refine((c) => c.reduce((sum, x) => sum + x.weight, 0) === 100, "Rubric weights must add up to 100.")
  .refine((c) => new Set(c.map((x) => x.name.toLowerCase())).size === c.length, "Rubric criteria need different names.");

const versionFields = z.object({
  instructions: z.string().trim().min(1, "Write the task instructions.").max(20_000),
  timeLimitMinutes: z.coerce.number().int().min(5, "At least 5 minutes.").max(240, "At most 240 minutes.").default(30),
  assistantEnabled: z.boolean().default(true),
  rubric: rubricSchema,
  language: z.enum(LANGUAGES, "Choose a language.").default("python"),
  starterCode: z.string().max(50_000).default(""),
  starterTests: z.string().max(50_000).default(""),
  hiddenTests: z.string().max(50_000).default(""),
});

const hiddenTestsPresent = (v: { rubric: RubricCriterion[]; hiddenTests: string }) =>
  !v.rubric.some((c) => c.scoredBy === "hidden_tests") || v.hiddenTests.trim().length > 0;
const hiddenTestsMessage = "A criterion is marked by the hidden tests, so add hidden tests (or have a recruiter mark it).";

export const versionInput = versionFields.refine(hiddenTestsPresent, hiddenTestsMessage);

export const templateInput = versionFields
  .extend({ name: z.string().trim().min(1, "Give the template a name.").max(200) })
  .refine(hiddenTestsPresent, hiddenTestsMessage);

export interface TemplateSummary {
  id: string;
  name: string;
  latestVersion: number;
}

export interface TemplateVersion {
  id: string;
  version: number;
  instructions: string;
  timeLimitMinutes: number;
  assistantEnabled: boolean;
  rubric: RubricCriterion[];
  language: Language;
  starterCode: string;
  starterTests: string;
  hiddenTests: string;
  createdAt: Date;
}

async function writeVersion(
  tx: Tx,
  a: AgencyActor,
  templateId: string,
  version: number,
  v: z.infer<typeof versionInput>,
): Promise<string> {
  const [row] = await tx
    .insert(taskTemplateVersions)
    .values({ templateId, agencyId: a.agencyId, version, createdBy: a.id, ...v })
    .returning({ id: taskTemplateVersions.id });
  if (!row) throw new Error("Insert returned no row");
  return row.id;
}

export async function createTemplate(database: Db, actor: CurrentUser, input: unknown) {
  const a = requireAgency(actor, "templates.manage");
  const { name, ...v } = parse(templateInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    const [template] = await tx
      .insert(taskTemplates)
      .values({ agencyId: a.agencyId, name, createdBy: a.id })
      .returning({ id: taskTemplates.id });
    if (!template) throw new Error("Insert returned no row");
    const versionId = await writeVersion(tx, a, template.id, 1, v);
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "task_template.created",
      targetType: "task_template",
      targetId: template.id,
    });
    return { templateId: template.id, versionId };
  });
}

/** "Editing" a template: writes the next version. */
export async function addTemplateVersion(database: Db, actor: CurrentUser, templateId: string, input: unknown) {
  const a = requireAgency(actor, "templates.manage");
  parse(z.uuid(), templateId);
  const v = parse(versionInput, input);
  return withAgency(database, a.agencyId, async (tx) => {
    // Lock the template row so two edits at once get versions n+1 and n+2.
    const [template] = await tx.select().from(taskTemplates).where(eq(taskTemplates.id, templateId)).for("update");
    if (!template) throw notFound("Template not found.");
    const [{ latest } = { latest: 0 }] = await tx
      .select({ latest: max(taskTemplateVersions.version) })
      .from(taskTemplateVersions)
      .where(eq(taskTemplateVersions.templateId, templateId));
    const version = (latest ?? 0) + 1;
    const versionId = await writeVersion(tx, a, templateId, version, v);
    await recordAudit(tx, {
      actor: userActor(a),
      agencyId: a.agencyId,
      action: "task_template.version_created",
      targetType: "task_template_version",
      targetId: versionId,
      metadata: { version },
    });
    return { versionId, version };
  });
}

export async function listTemplates(database: Db, actor: CurrentUser): Promise<TemplateSummary[]> {
  const a = requireAgency(actor, "templates.manage");
  return withAgency(database, a.agencyId, (tx) =>
    tx
      .select({ id: taskTemplates.id, name: taskTemplates.name, latestVersion: max(taskTemplateVersions.version) })
      .from(taskTemplates)
      .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.templateId, taskTemplates.id))
      .groupBy(taskTemplates.id)
      .orderBy(asc(taskTemplates.name))
      .then((rows) => rows.map((r) => ({ ...r, latestVersion: r.latestVersion ?? 1 }))),
  );
}

export async function getTemplate(database: Db, actor: CurrentUser, templateId: string) {
  const a = requireAgency(actor, "templates.manage");
  parse(z.uuid(), templateId);
  return withAgency(database, a.agencyId, async (tx) => {
    const [template] = await tx.select().from(taskTemplates).where(eq(taskTemplates.id, templateId));
    if (!template) throw notFound("Template not found.");
    const versions: TemplateVersion[] = await tx
      .select({
        id: taskTemplateVersions.id,
        version: taskTemplateVersions.version,
        instructions: taskTemplateVersions.instructions,
        timeLimitMinutes: taskTemplateVersions.timeLimitMinutes,
        assistantEnabled: taskTemplateVersions.assistantEnabled,
        rubric: taskTemplateVersions.rubric,
        language: taskTemplateVersions.language,
        starterCode: taskTemplateVersions.starterCode,
        starterTests: taskTemplateVersions.starterTests,
        hiddenTests: taskTemplateVersions.hiddenTests,
        createdAt: taskTemplateVersions.createdAt,
      })
      .from(taskTemplateVersions)
      .where(and(eq(taskTemplateVersions.templateId, templateId)))
      .orderBy(desc(taskTemplateVersions.version));
    return { id: template.id, name: template.name, versions };
  });
}

/** Each template's latest version, for choosing one when creating an assessment. */
export async function listTemplateChoices(
  database: Db,
  actor: CurrentUser,
): Promise<{ versionId: string; name: string; version: number }[]> {
  const a = requireAgency(actor, "roles.manage");
  return withAgency(database, a.agencyId, (tx) =>
    tx
      .selectDistinctOn([taskTemplates.id], {
        versionId: taskTemplateVersions.id,
        name: taskTemplates.name,
        version: taskTemplateVersions.version,
      })
      .from(taskTemplates)
      .innerJoin(taskTemplateVersions, eq(taskTemplateVersions.templateId, taskTemplates.id))
      .orderBy(taskTemplates.id, desc(taskTemplateVersions.version)),
  );
}
