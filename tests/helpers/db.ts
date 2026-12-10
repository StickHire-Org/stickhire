import { sql } from "drizzle-orm";
import { afterAll } from "vitest";
import { createDb, type Db } from "@/db/client";
import {
  assessments,
  assessmentSessions,
  jobRoles,
  type RubricCriterion,
  taskTemplates,
  taskTemplateVersions,
  users,
  type UserRole,
} from "@/db/schema";
import { NOTICE_VERSION } from "@/lib/candidate-notice";
import type { CurrentUser } from "@/lib/current-user";
import { createAgencyWithAdmin } from "../../scripts/admin";

/**
 * Two connections to the test database:
 * - app: the restricted stickhire_app role, exactly as the web app connects.
 * - owner: the table owner, for setting up fixtures that the app cannot.
 */
const app = createDb(process.env.TEST_DATABASE_URL!);
const owner = createDb(process.env.TEST_DATABASE_OWNER_URL!);

export const appDb: Db = app.db;
export const ownerDb: Db = owner.db;

afterAll(async () => {
  await app.pool.end();
  await owner.pool.end();
});

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

function toCurrentUser(row: typeof users.$inferSelect): CurrentUser {
  return { id: row.id, email: row.email, name: row.name, role: row.role, agencyId: row.agencyId };
}

/** A fresh agency with an admin and a recruiter. Synthetic. */
export async function makeAgency() {
  const tag = unique();
  const { agency, admin } = await createAgencyWithAdmin(ownerDb, {
    name: `Synthetic Agency ${tag}`,
    adminEmail: `admin-${tag}@agency.example`,
    privacyContactEmail: `privacy-${tag}@agency.example`,
  });
  const recruiter = await makeUser(agency.id, "recruiter");
  return { agency, admin: toCurrentUser(admin), recruiter };
}

export const SAMPLE_RUBRIC = [
  { name: "Correctness", description: "Works as asked.", weight: 60 },
  { name: "Testing", description: "Covers the change.", weight: 40 },
];

export interface TaskOptions {
  language?: "python" | "javascript";
  timeLimitMinutes?: number;
  assistantEnabled?: boolean;
  starterCode?: string;
  starterTests?: string;
  hiddenTests?: string;
  rubric?: RubricCriterion[];
}

/** A job role, a one-version template and an open assessment, written by the owner. */
export async function makeAssessment(agencyId: string, createdBy: string, task: TaskOptions = {}) {
  const [role] = await ownerDb.insert(jobRoles).values({ agencyId, title: `Role ${unique()}`, createdBy }).returning();
  const [template] = await ownerDb.insert(taskTemplates).values({ agencyId, name: `Task ${unique()}`, createdBy }).returning();
  const [version] = await ownerDb
    .insert(taskTemplateVersions)
    .values({ agencyId, templateId: template!.id, version: 1, instructions: "Synthetic task.", rubric: SAMPLE_RUBRIC, createdBy, ...task })
    .returning();
  const [assessment] = await ownerDb
    .insert(assessments)
    .values({ agencyId, jobRoleId: role!.id, templateVersionId: version!.id, createdBy })
    .returning();
  return { roleId: role!.id, templateId: template!.id, versionId: version!.id, assessmentId: assessment!.id };
}

/** A started session, written by the owner. */
export async function makeSession(agencyId: string, assessmentId: string) {
  const now = new Date();
  const [s] = await ownerDb
    .insert(assessmentSessions)
    .values({
      agencyId,
      assessmentId,
      candidateRef: crypto.randomUUID(),
      startedAt: now,
      noticeVersion: NOTICE_VERSION,
      noticeAcknowledgedAt: now,
    })
    .returning();
  return s!.sessionId;
}

export async function makeUser(agencyId: string | null, role: UserRole): Promise<CurrentUser> {
  const [row] = await ownerDb
    .insert(users)
    .values({ email: `${role}-${unique()}@agency.example`, role, agencyId })
    .returning();
  return toCurrentUser(row!);
}

/** Runs a query as the app role with the given agency context. */
export async function asAgency<T>(agencyId: string | null, query: ReturnType<typeof sql>): Promise<T[]> {
  return appDb.transaction(async (tx) => {
    if (agencyId) await tx.execute(sql`select set_config('app.agency_id', ${agencyId}, true)`);
    const res = await tx.execute(query);
    return res.rows as T[];
  });
}

/**
 * Expects a database call to fail with a Postgres error matching pattern.
 * Drizzle wraps Postgres errors, so this checks the original error (cause)
 * as well as the wrapper.
 */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (err) {
    error = err;
  }
  if (!error) throw new Error(`Expected a database error matching ${pattern}, but the call succeeded`);
  const e = error as { message?: string; cause?: { message?: string; constraint?: string } };
  const text = [e.message, e.cause?.message, e.cause?.constraint].filter(Boolean).join(" | ");
  if (!pattern.test(text)) throw new Error(`Expected a database error matching ${pattern}, got: ${text}`);
}
