/**
 * Database schema. Source: docs/Product Architecture and Data Schema.docx,
 * plus the tables Phase 1 needs for sign-in, roles and the audit log.
 *
 * Conventions:
 * - Every table that holds agency data has a non-null agency_id. Row-level
 *   security (see the rls migration) uses it to keep agencies apart.
 * - Fixed value lists are varchar columns with CHECK constraints rather than
 *   Postgres enums, so adding a value later is a one-line migration.
 * - Child tables reference (session_id, agency_id) together, so a row can
 *   never point at a session that belongs to a different agency.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Sets the value list allowed in a varchar column. */
const oneOf = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(", ")})`);

// ---------------------------------------------------------------------------
// Value lists
// ---------------------------------------------------------------------------

/** Who a signed-in user is. Candidates never sign in; they use a link. */
export const USER_ROLES = ["agency_admin", "recruiter", "stickhire_staff"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/**
 * Telemetry event types. KEY, PASTE and FOCUS come from the data schema
 * document; RUN, TEST_RESULT and ASSISTANT were added for Phase 3. Every
 * type stores metadata only: no code, key values or prompt text.
 */
export const EVENT_TYPES = ["KEY", "PASTE", "FOCUS", "RUN", "TEST_RESULT", "ASSISTANT"] as const;
export const KEY_CATEGORIES = ["letter", "digit", "symbol", "delete", "enter", "other"] as const;
export const AREAS = ["editor", "assistant", "notes", "unknown"] as const;

/** Task languages the sandbox can run (see src/lib/sandbox/languages.ts). */
export const LANGUAGES = ["python", "javascript"] as const;
export type Language = (typeof LANGUAGES)[number];

/** Metadata values for the event types added in Phase 3. */
export const RUN_STATUSES = ["passed", "failed", "error", "timeout"] as const;
export const ASSISTANT_ACTIONS = ["prompt", "reply", "insert"] as const;
export const FOCUS_STATES = ["hidden", "visible"] as const;

export const SESSION_END_REASONS = ["submitted", "time_expired"] as const;
// "notes" (Phase 4) is the candidate's written explanation. It is work
// product, kept for the agency's work retention period like the code.
export const WORK_FILES = ["solution", "tests", "notes"] as const;
export const CODE_RUN_KINDS = ["candidate", "submission"] as const;
export const CODE_RUN_STATUSES = ["queued", "running", ...RUN_STATUSES] as const;

/** Integrity rules (Phase 4, ADR 008). A flag asks a person to look; it never changes a score. */
export const FLAG_RULES = ["paste_ratio", "typing_rhythm"] as const;
export type FlagRule = (typeof FLAG_RULES)[number];
/** A reviewer's decision on a flag. */
export const FLAG_DECISIONS = ["no_concern", "follow_up"] as const;
export type FlagDecision = (typeof FLAG_DECISIONS)[number];
/** Recruiter marks for a rubric criterion: 0 (not shown) to 4 (fully shown). */
export const MAX_MARK = 4;

export const OUTCOME_CHECKPOINTS = ["DAY30", "WINDOW_END"] as const;
export const OUTCOME_RESULTS = ["STAYED", "LEFT", "REBATE"] as const;
export const OUTCOME_REASONS = ["skills", "fit", "left_for_other_offer", "client_change", "other"] as const;
export type OutcomeCheckpoint = (typeof OUTCOME_CHECKPOINTS)[number];
export type OutcomeResult = (typeof OUTCOME_RESULTS)[number];
export type OutcomeReason = (typeof OUTCOME_REASONS)[number];
/** How an outcome reached StickHire: signed in, or from the button page an outcome email links to. */
export const OUTCOME_SOURCES = ["app", "email_link"] as const;
export const PROMPT_KINDS = ["first", "reminder"] as const;

// ---------------------------------------------------------------------------
// Agencies and staff
// ---------------------------------------------------------------------------

/** How long work product is kept unless the agency chooses otherwise (days). */
export const DEFAULT_WORK_RETENTION_DAYS = 90;
/** The agency's rebate window unless it chooses otherwise (days). Copied onto each placement. */
export const DEFAULT_REBATE_WINDOW_DAYS = 90;
/**
 * How long assessments and scores are kept after the session ends (months),
 * an agency setting (Phase 6, ADR 010). The minimum of 12 months leaves time
 * for a hire to be placed and its rebate window to run; the retention job
 * also never deletes a session that still has a placement.
 */
export const DEFAULT_ASSESSMENT_RETENTION_MONTHS = 24;
export const MIN_ASSESSMENT_RETENTION_MONTHS = 12;
export const MAX_ASSESSMENT_RETENTION_MONTHS = 60;

/** A recruitment agency: the data controller for its assessments. */
export const agencies = pgTable(
  "agencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 200 }).notNull(),
    // Where candidates send requests about their data (access, review,
    // adjustments). Shown in the candidate notice. The agency's own
    // address, not a person's. Invites are blocked until it is set.
    privacyContactEmail: varchar("privacy_contact_email", { length: 320 }),
    // Retention for work product and assistant conversation, an agency
    // setting per the compliance framework. Enforced from Phase 3.
    workRetentionDays: integer("work_retention_days").notNull().default(DEFAULT_WORK_RETENTION_DAYS),
    // Phase 5: the outcome loop. Both are copied onto each placement when
    // it is recorded, so a later change does not alter old placements.
    rebateWindowDays: integer("rebate_window_days").notNull().default(DEFAULT_REBATE_WINDOW_DAYS),
    day30Prompts: boolean("day30_prompts").notNull().default(false),
    // Phase 6: how long sessions, scores, flags and marks are kept.
    assessmentRetentionMonths: integer("assessment_retention_months")
      .notNull()
      .default(DEFAULT_ASSESSMENT_RETENTION_MONTHS),
    createdAt: createdAt(),
  },
  () => [
    check("agencies_work_retention_range", sql`work_retention_days BETWEEN 1 AND 365`),
    check("agencies_rebate_window_range", sql`rebate_window_days BETWEEN 1 AND 365`),
    check(
      "agencies_assessment_retention_range",
      sql.raw(
        `assessment_retention_months BETWEEN ${MIN_ASSESSMENT_RETENTION_MONTHS} AND ${MAX_ASSESSMENT_RETENTION_MONTHS}`,
      ),
    ),
  ],
);

/**
 * Agency staff and StickHire staff. Each agency user belongs to exactly one
 * agency. StickHire staff belong to none and get no default access to
 * agency data. Column names id, name, email, emailVerified and image are
 * required by the Auth.js adapter.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 200 }),
    email: varchar("email", { length: 320 }).notNull().unique(),
    emailVerified: timestamp("email_verified", { withTimezone: true }),
    image: text("image"),
    agencyId: uuid("agency_id").references(() => agencies.id),
    role: varchar("role", { length: 20 }).$type<UserRole>().notNull(),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("users_role_valid", oneOf("role", USER_ROLES)),
    // Emails are stored lower-case so uniqueness is case-insensitive.
    check("users_email_lowercase", sql`email = lower(email)`),
    // Agency users must have an agency; StickHire staff must not.
    check(
      "users_agency_matches_role",
      sql`(role = 'stickhire_staff' AND agency_id IS NULL) OR (role <> 'stickhire_staff' AND agency_id IS NOT NULL)`,
    ),
    index("users_agency_idx").on(t.agencyId),
  ],
);

/**
 * Required by the Auth.js adapter for social logins (Google, GitHub and so
 * on). StickHire uses email links only, so this table stays empty.
 */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<"oauth" | "oidc" | "email" | "webauthn">().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

/** Auth.js database sessions for signed-in staff. */
export const authSessions = pgTable("auth_sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});

/** Auth.js magic-link tokens. Auth.js stores these hashed. */
export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------------------------------------------------------------------------
// Agency flow: job roles, task templates, assessments
// ---------------------------------------------------------------------------

/** A position the agency is hiring for. Called "job role" to keep it apart from user roles. */
export const jobRoles = pgTable(
  "job_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    title: varchar("title", { length: 200 }).notNull(),
    description: text("description"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    unique("job_roles_id_agency_key").on(t.id, t.agencyId),
    index("job_roles_agency_idx").on(t.agencyId),
  ],
);

/** A named task. Its content lives in versions, which never change once written. */
export const taskTemplates = pgTable(
  "task_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    name: varchar("name", { length: 200 }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("task_templates_id_agency_key").on(t.id, t.agencyId),
    index("task_templates_agency_idx").on(t.agencyId),
  ],
);

/**
 * Who marks a rubric criterion: the hidden tests (the share that passed)
 * or a recruiter (0 to 4). Added in Phase 4; criteria saved before then
 * have no value and are marked by a recruiter.
 */
export const SCORED_BY = ["hidden_tests", "recruiter"] as const;
export type ScoredBy = (typeof SCORED_BY)[number];

/** One scoring criterion. Weights across a rubric add up to 100. */
export interface RubricCriterion {
  name: string;
  description: string;
  weight: number;
  scoredBy?: ScoredBy;
}

/**
 * One version of a task. Editing a template writes a new version, so every
 * candidate on an assessment is scored against exactly the same task.
 */
export const taskTemplateVersions = pgTable(
  "task_template_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    templateId: uuid("template_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    version: integer("version").notNull(),
    instructions: text("instructions").notNull(),
    timeLimitMinutes: integer("time_limit_minutes").notNull().default(30),
    assistantEnabled: boolean("assistant_enabled").notNull().default(true),
    rubric: jsonb("rubric").$type<RubricCriterion[]>().notNull(),
    // Added in Phase 3 with the sandbox (ADR 005).
    language: varchar("language", { length: 20 }).$type<Language>().notNull().default("python"),
    starterCode: text("starter_code").notNull().default(""),
    // Tests the candidate sees and can edit.
    starterTests: text("starter_tests").notNull().default(""),
    // Tests run only on submission, for scoring. Never sent to the candidate.
    hiddenTests: text("hidden_tests").notNull().default(""),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "task_template_versions_template_fk",
      columns: [t.templateId, t.agencyId],
      foreignColumns: [taskTemplates.id, taskTemplates.agencyId],
    }),
    unique("task_template_versions_template_version_key").on(t.templateId, t.version),
    unique("task_template_versions_id_agency_key").on(t.id, t.agencyId),
    check("task_template_versions_version_positive", sql`version >= 1`),
    check("task_template_versions_time_limit_range", sql`time_limit_minutes BETWEEN 5 AND 240`),
    check("task_template_versions_rubric_is_array", sql`jsonb_typeof(rubric) = 'array'`),
    check("task_template_versions_language_valid", oneOf("language", LANGUAGES)),
  ],
);

/**
 * A job role paired with one task template version: the "role simulation
 * version" that assessment_sessions.assessment_id refers to.
 */
export const assessments = pgTable(
  "assessments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    jobRoleId: uuid("job_role_id").notNull(),
    templateVersionId: uuid("template_version_id").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: "assessments_job_role_fk",
      columns: [t.jobRoleId, t.agencyId],
      foreignColumns: [jobRoles.id, jobRoles.agencyId],
    }),
    foreignKey({
      name: "assessments_template_version_fk",
      columns: [t.templateVersionId, t.agencyId],
      foreignColumns: [taskTemplateVersions.id, taskTemplateVersions.agencyId],
    }),
    unique("assessments_id_agency_key").on(t.id, t.agencyId),
    index("assessments_job_role_idx").on(t.jobRoleId),
  ],
);

// ---------------------------------------------------------------------------
// Assessments (from the data schema document)
// ---------------------------------------------------------------------------

/** One candidate's assessment session. */
export const assessmentSessions = pgTable(
  "assessment_sessions",
  {
    sessionId: uuid("session_id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    candidateRef: uuid("candidate_ref").notNull(),
    assessmentId: uuid("assessment_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // Coarse browser and screen category only. No device fingerprint.
    clientSummary: text("client_summary"),
    // Which candidate notice was shown, and when the candidate confirmed
    // reading it. A session cannot exist without both.
    noticeVersion: varchar("notice_version", { length: 40 }).notNull(),
    noticeAcknowledgedAt: timestamp("notice_acknowledged_at", { withTimezone: true }).notNull(),
    // False when timing signals are switched off as a reasonable
    // adjustment; the recruiter then assesses the work alone.
    timingSignalsEnabled: boolean("timing_signals_enabled").notNull().default(true),
    // started_at plus the task's time limit. The session can be resumed
    // until then; after it, the session ends and saved work is submitted.
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    endReason: varchar("end_reason", { length: 20 }),
  },
  (t) => [
    check("assessment_sessions_end_reason_valid", sql`end_reason IS NULL OR ${oneOf("end_reason", SESSION_END_REASONS)}`),
    check("assessment_sessions_ended_consistent", sql`(ended_at IS NULL) = (end_reason IS NULL)`),
    foreignKey({
      name: "assessment_sessions_assessment_fk",
      columns: [t.assessmentId, t.agencyId],
      foreignColumns: [assessments.id, assessments.agencyId],
    }),
    unique("assessment_sessions_session_agency_key").on(t.sessionId, t.agencyId),
    index("assessment_sessions_agency_idx").on(t.agencyId),
  ],
);

/**
 * The single-use link a candidate opens. Only a SHA-256 hash of the token
 * is stored. The link can start a session once; after that, the same
 * browser resumes with a separate resume secret (also stored hashed).
 */
export const assessmentLinks = pgTable(
  "assessment_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    assessmentId: uuid("assessment_id").notNull(),
    candidateRef: uuid("candidate_ref").notNull(),
    tokenHash: bytea("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    sessionId: uuid("session_id").unique(),
    resumeHash: bytea("resume_hash"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // Set false by the recruiter to switch timing signals off in advance,
    // as a reasonable adjustment. The candidate can also switch them off.
    timingSignalsEnabled: boolean("timing_signals_enabled").notNull().default(true),
  },
  (t) => [
    foreignKey({
      name: "assessment_links_assessment_fk",
      columns: [t.assessmentId, t.agencyId],
      foreignColumns: [assessments.id, assessments.agencyId],
    }),
    foreignKey({
      name: "assessment_links_session_fk",
      columns: [t.sessionId, t.agencyId],
      foreignColumns: [assessmentSessions.sessionId, assessmentSessions.agencyId],
    }),
    // Starting a link sets all three together.
    check(
      "assessment_links_started_consistent",
      sql`(started_at IS NULL AND session_id IS NULL AND resume_hash IS NULL) OR (started_at IS NOT NULL AND session_id IS NOT NULL AND resume_hash IS NOT NULL)`,
    ),
    index("assessment_links_agency_idx").on(t.agencyId),
    index("assessment_links_assessment_idx").on(t.assessmentId),
  ],
);

/**
 * Raw telemetry: timing and counts, never key values or content.
 * A plain table rather than a TimescaleDB hypertable (see ADR 001).
 * agency_id is not in the source document; it is added so row-level
 * security can check it directly.
 */
export const telemetryEvents = pgTable(
  "telemetry_events",
  {
    eventTime: timestamp("event_time", { withTimezone: true }).notNull(),
    sessionId: uuid("session_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    eventType: varchar("event_type", { length: 20 }).notNull(),
    keyCategory: varchar("key_category", { length: 10 }),
    dwellMs: integer("dwell_ms"),
    flightMs: integer("flight_ms"),
    payloadSize: integer("payload_size"),
    area: varchar("area", { length: 20 }),
    // Phase 3 metadata. Still no content: statuses, counts and durations.
    focusState: varchar("focus_state", { length: 10 }),
    runStatus: varchar("run_status", { length: 12 }),
    durationMs: integer("duration_ms"),
    passCount: integer("pass_count"),
    failCount: integer("fail_count"),
    assistantAction: varchar("assistant_action", { length: 10 }),
  },
  (t) => [
    foreignKey({
      name: "telemetry_events_session_fk",
      columns: [t.sessionId, t.agencyId],
      foreignColumns: [assessmentSessions.sessionId, assessmentSessions.agencyId],
    }).onDelete("cascade"),
    check("telemetry_events_type_valid", oneOf("event_type", EVENT_TYPES)),
    check("telemetry_events_key_category_valid", sql`key_category IS NULL OR ${oneOf("key_category", KEY_CATEGORIES)}`),
    check("telemetry_events_area_valid", sql`area IS NULL OR ${oneOf("area", AREAS)}`),
    check(
      "telemetry_events_non_negative",
      sql`coalesce(dwell_ms, 0) >= 0 AND coalesce(flight_ms, 0) >= 0 AND coalesce(payload_size, 0) >= 0 AND coalesce(duration_ms, 0) >= 0 AND coalesce(pass_count, 0) >= 0 AND coalesce(fail_count, 0) >= 0`,
    ),
    check("telemetry_events_focus_state_valid", sql`focus_state IS NULL OR ${oneOf("focus_state", FOCUS_STATES)}`),
    check("telemetry_events_run_status_valid", sql`run_status IS NULL OR ${oneOf("run_status", RUN_STATUSES)}`),
    check(
      "telemetry_events_assistant_action_valid",
      sql`assistant_action IS NULL OR ${oneOf("assistant_action", ASSISTANT_ACTIONS)}`,
    ),
    index("telemetry_events_session_time_idx").on(t.sessionId, t.eventTime),
    // Supports the 90-day retention delete.
    index("telemetry_events_time_idx").on(t.eventTime),
  ],
);

// ---------------------------------------------------------------------------
// Work product (Phase 3). Kept for the agency's work retention period.
// ---------------------------------------------------------------------------

const sessionFk = (name: string, t: { sessionId: AnyPgColumn; agencyId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.sessionId, t.agencyId],
    foreignColumns: [assessmentSessions.sessionId, assessmentSessions.agencyId],
  }).onDelete("cascade");

/** The candidate's current solution and tests, autosaved. */
export const workFiles = pgTable(
  "work_files",
  {
    sessionId: uuid("session_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    file: varchar("file", { length: 20 }).notNull(),
    content: text("content").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.file] }),
    sessionFk("work_files_session_fk", t),
    check("work_files_file_valid", oneOf("file", WORK_FILES)),
  ],
);

/** The candidate's conversation with the in-sandbox AI assistant. */
export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    sender: varchar("sender", { length: 10 }).notNull(),
    content: text("content").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    sessionFk("assistant_messages_session_fk", t),
    check("assistant_messages_sender_valid", sql`sender IN ('candidate', 'assistant')`),
    index("assistant_messages_session_idx").on(t.sessionId, t.createdAt),
  ],
);

/**
 * One sandbox run. "candidate" runs are the candidate pressing Run tests;
 * the "submission" run executes the hidden tests once the session ends.
 * The code that ran is a snapshot, so later edits do not change history.
 */
export const codeRuns = pgTable(
  "code_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    kind: varchar("kind", { length: 12 }).notNull(),
    status: varchar("status", { length: 12 }).notNull().default("queued"),
    solution: text("solution").notNull(),
    tests: text("tests").notNull(),
    passCount: integer("pass_count"),
    failCount: integer("fail_count"),
    durationMs: integer("duration_ms"),
    output: text("output"),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // Phase 7: when the runner claimed it, and how many times. A run whose
    // runner stopped is claimed again (submission runs, up to a limit); a
    // late result from the old claim is ignored (see processNextRun).
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
  },
  (t) => [
    sessionFk("code_runs_session_fk", t),
    check("code_runs_kind_valid", oneOf("kind", CODE_RUN_KINDS)),
    check("code_runs_status_valid", oneOf("status", CODE_RUN_STATUSES)),
    index("code_runs_session_idx").on(t.sessionId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Scoring and integrity (Phase 4, ADR 008)
// ---------------------------------------------------------------------------

/**
 * What the scoring rules measured for one session, worked out once when
 * the session's hidden tests finish (src/lib/scoring). Stored because the
 * raw telemetry it comes from is deleted after 90 days. Kept for the life
 * of the agency record, per the compliance framework's "session features
 * and scores" row. Numbers and counts only: no code or text.
 */
export const sessionFeatures = pgTable(
  "session_features",
  {
    sessionId: uuid("session_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    rulesVersion: varchar("rules_version", { length: 20 }).notNull(),
    features: jsonb("features").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [sessionFk("session_features_session_fk", t)],
);

/**
 * A rule asking a person to look at something. Written by the worker
 * only. A flag never changes a score and never decides anything.
 */
export const integrityFlags = pgTable(
  "integrity_flags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    rule: varchar("rule", { length: 20 }).notNull(),
    rulesVersion: varchar("rules_version", { length: 20 }).notNull(),
    // The numbers behind the flag, shown to the reviewer.
    evidence: jsonb("evidence").$type<Record<string, number>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    sessionFk("integrity_flags_session_fk", t),
    check("integrity_flags_rule_valid", oneOf("rule", FLAG_RULES)),
    unique("integrity_flags_session_rule_key").on(t.sessionId, t.rule, t.rulesVersion),
    unique("integrity_flags_id_agency_key").on(t.id, t.agencyId),
    index("integrity_flags_agency_idx").on(t.agencyId),
  ],
);

/**
 * A person's decision on a flag. Append-only: changing a decision adds a
 * new row, and the latest row is the current decision.
 */
export const flagReviews = pgTable(
  "flag_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    flagId: uuid("flag_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    decision: varchar("decision", { length: 12 }).notNull(),
    note: varchar("note", { length: 500 }).notNull().default(""),
    reviewedBy: uuid("reviewed_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "flag_reviews_flag_fk",
      columns: [t.flagId, t.agencyId],
      foreignColumns: [integrityFlags.id, integrityFlags.agencyId],
    }).onDelete("cascade"),
    check("flag_reviews_decision_valid", oneOf("decision", FLAG_DECISIONS)),
    index("flag_reviews_flag_idx").on(t.flagId, t.createdAt),
  ],
);

/**
 * A recruiter's mark for one rubric criterion. Append-only: re-marking
 * adds a row, and the latest row per criterion counts. The criterion is
 * stored by position and name, from the template version's rubric.
 */
export const rubricMarks = pgTable(
  "rubric_marks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    criterionIndex: integer("criterion_index").notNull(),
    criterionName: varchar("criterion_name", { length: 100 }).notNull(),
    mark: integer("mark").notNull(),
    markedBy: uuid("marked_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    sessionFk("rubric_marks_session_fk", t),
    check("rubric_marks_mark_range", sql`mark BETWEEN 0 AND 4`),
    check("rubric_marks_criterion_range", sql`criterion_index BETWEEN 0 AND 9`),
    index("rubric_marks_session_idx").on(t.sessionId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// The outcome loop (Phase 5, ADR 009)
// ---------------------------------------------------------------------------

/**
 * A candidate the agency placed, recorded from their report. Not in the
 * data schema document: it is needed to know when the rebate window ends.
 * The window length and the day-30 choice are copied from the agency's
 * settings when the placement is recorded, and never change afterwards.
 * Dates are London calendar dates (src/lib/london.ts).
 */
export const placements = pgTable(
  "placements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    // Always set for now; placements without an assessment (an ATS
    // integration) may come later, as placement_outcomes.session_id allows.
    sessionId: uuid("session_id").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    rebateWindowDays: integer("rebate_window_days").notNull(),
    day30Prompt: boolean("day30_prompt").notNull(),
    windowEndDate: date("window_end_date", { mode: "string" }).notNull(),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id),
    // Phase 6: true once a pooled copy has been made. No date, so the
    // pooled records cannot be matched to placements by when they were made.
    copied: boolean("copied").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    sessionFk("placements_session_fk", t),
    unique("placements_session_key").on(t.sessionId),
    unique("placements_id_agency_key").on(t.id, t.agencyId),
    check("placements_window_range", sql`rebate_window_days BETWEEN 1 AND 365`),
    check("placements_window_end_consistent", sql`window_end_date = start_date + rebate_window_days`),
    index("placements_agency_idx").on(t.agencyId),
  ],
);

/**
 * A correction to a placement's start date. Placements are never edited:
 * a correction is a new row, and the latest one is the start date in use.
 * The window end moves with it; the window length stays as recorded.
 */
export const placementCorrections = pgTable(
  "placement_corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    windowEndDate: date("window_end_date", { mode: "string" }).notNull(),
    correctedBy: uuid("corrected_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "placement_corrections_placement_fk",
      columns: [t.placementId, t.agencyId],
      foreignColumns: [placements.id, placements.agencyId],
    }).onDelete("cascade"),
    check("placement_corrections_window_range", sql`window_end_date - start_date BETWEEN 1 AND 365`),
    index("placement_corrections_placement_idx").on(t.placementId, t.createdAt),
  ],
);

/**
 * An outcome email that was sent. The email's link holds a token; only its
 * SHA-256 hash is stored. Opening the link shows buttons and records
 * nothing; pressing one records the outcome, once per checkpoint.
 */
export const outcomePrompts = pgTable(
  "outcome_prompts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    placementId: uuid("placement_id").notNull(),
    checkpoint: varchar("checkpoint", { length: 10 }).notNull(),
    kind: varchar("kind", { length: 10 }).notNull(),
    // The checkpoint's date when the email was sent.
    dueDate: date("due_date", { mode: "string" }).notNull(),
    recipientUserId: uuid("recipient_user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: bytea("token_hash").notNull().unique(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "outcome_prompts_placement_fk",
      columns: [t.placementId, t.agencyId],
      foreignColumns: [placements.id, placements.agencyId],
    }).onDelete("cascade"),
    check("outcome_prompts_checkpoint_valid", oneOf("checkpoint", OUTCOME_CHECKPOINTS)),
    check("outcome_prompts_kind_valid", oneOf("kind", PROMPT_KINDS)),
    // Once per checkpoint, kind and due date: if a start date is corrected,
    // the checkpoint moves and is asked about again on its new date.
    unique("outcome_prompts_once_key").on(t.placementId, t.checkpoint, t.kind, t.dueDate),
  ],
);

/**
 * What happened after a placement, reported by the agency. From the data
 * schema document, plus (Phase 5) the placement it belongs to, who
 * recorded it and how. Append-only: a correction adds a row, and the
 * latest row per checkpoint counts.
 */
export const placementOutcomes = pgTable(
  "placement_outcomes",
  {
    outcomeId: uuid("outcome_id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id"),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    placementId: uuid("placement_id").notNull(),
    checkpoint: varchar("checkpoint", { length: 10 }).notNull(),
    result: varchar("result", { length: 12 }).notNull(),
    reasonCategory: varchar("reason_category", { length: 20 }),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id),
    source: varchar("source", { length: 12 }).notNull(),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "placement_outcomes_session_fk",
      columns: [t.sessionId, t.agencyId],
      foreignColumns: [assessmentSessions.sessionId, assessmentSessions.agencyId],
    }),
    foreignKey({
      name: "placement_outcomes_placement_fk",
      columns: [t.placementId, t.agencyId],
      foreignColumns: [placements.id, placements.agencyId],
    }).onDelete("cascade"),
    check("placement_outcomes_checkpoint_valid", oneOf("checkpoint", OUTCOME_CHECKPOINTS)),
    check("placement_outcomes_result_valid", oneOf("result", OUTCOME_RESULTS)),
    check(
      "placement_outcomes_reason_valid",
      sql`reason_category IS NULL OR ${oneOf("reason_category", OUTCOME_REASONS)}`,
    ),
    // A reason goes with "left" and "rebate", never with "stayed".
    check("placement_outcomes_reason_matches_result", sql`(result = 'STAYED') = (reason_category IS NULL)`),
    check("placement_outcomes_source_valid", oneOf("source", OUTCOME_SOURCES)),
    index("placement_outcomes_agency_idx").on(t.agencyId),
    index("placement_outcomes_placement_idx").on(t.placementId, t.reportedAt),
  ],
);

// ---------------------------------------------------------------------------
// Pooling and protection (Phase 6, ADR 010)
// ---------------------------------------------------------------------------

/** Score bands in the pooled records. Bands only: never the score itself. */
export const SCORE_BANDS = ["0-24", "25-49", "50-74", "75-100"] as const;
export const WORK_BANDS = [...SCORE_BANDS, "incomplete"] as const;
export const AI_BANDS = [...SCORE_BANDS, "not_applicable"] as const;
export type WorkBand = (typeof WORK_BANDS)[number];
export type AiBand = (typeof AI_BANDS)[number];

/**
 * Every pooling threshold, in one place. Append-only: a change adds a row
 * (who, why, when) and the latest row applies. The checks are floors: a
 * setting can be made stricter here, but loosening one below the approved
 * value needs a reviewed migration.
 */
export const poolingSettings = pgTable(
  "pooling_settings",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    // The pool must hold at least this many agencies and placements, or the report shows nothing.
    minAgencies: integer("min_agencies").notNull(),
    minPlacements: integer("min_placements").notNull(),
    // Below this many placements in a band, the band shows "too few to say".
    minPerBand: integer("min_per_band").notNull(),
    // Only agencies whose "reports given" is at least this share are included.
    minReportsGivenPercent: integer("min_reports_given_percent").notNull(),
    // A band where one agency holds more than this share shows "too few to say".
    maxAgencySharePercent: integer("max_agency_share_percent").notNull(),
    // Days after a placement's final outcome is first recorded before it is copied.
    copyAfterDays: integer("copy_after_days").notNull(),
    // Null only for the first row, written by the migration.
    changedBy: uuid("changed_by").references(() => users.id),
    reason: varchar("reason", { length: 300 }).notNull(),
    createdAt: createdAt(),
  },
  () => [
    check("pooling_settings_min_agencies_floor", sql`min_agencies BETWEEN 5 AND 1000`),
    check("pooling_settings_min_placements_floor", sql`min_placements BETWEEN 30 AND 100000`),
    check("pooling_settings_min_per_band_floor", sql`min_per_band BETWEEN 5 AND 10000`),
    check("pooling_settings_reports_given_floor", sql`min_reports_given_percent BETWEEN 70 AND 100`),
    check("pooling_settings_agency_share_ceiling", sql`max_agency_share_percent BETWEEN 1 AND 40`),
    check("pooling_settings_copy_after_floor", sql`copy_after_days BETWEEN 30 AND 365`),
  ],
);

/**
 * A pooled calibration record: pseudonymous, not anonymous. It holds no
 * session, candidate, agency, template or date field. The agency appears
 * only as a keyed one-way code (src/lib/pooling/agency-code.ts) whose key
 * is kept outside the database. The ID is random and there are no
 * timestamps. The app can add rows but never read them; the only way out
 * is the thresholded report function (drizzle/0013).
 */
export const calibrationRecords = pgTable(
  "calibration_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyCode: varchar("agency_code", { length: 64 }).notNull(),
    rulesVersion: varchar("rules_version", { length: 20 }).notNull(),
    workBand: varchar("work_band", { length: 16 }).notNull(),
    aiBand: varchar("ai_band", { length: 16 }).notNull(),
    outcome: varchar("outcome", { length: 12 }).notNull(),
    reasonCategory: varchar("reason_category", { length: 20 }),
  },
  () => [
    check("calibration_records_agency_code_format", sql`agency_code ~ '^[0-9a-f]{64}$'`),
    check("calibration_records_work_band_valid", oneOf("work_band", WORK_BANDS)),
    check("calibration_records_ai_band_valid", oneOf("ai_band", AI_BANDS)),
    check("calibration_records_outcome_valid", oneOf("outcome", OUTCOME_RESULTS)),
    check(
      "calibration_records_reason_valid",
      sql`reason_category IS NULL OR ${oneOf("reason_category", OUTCOME_REASONS)}`,
    ),
    check("calibration_records_reason_matches_outcome", sql`(outcome = 'STAYED') = (reason_category IS NULL)`),
  ],
);

export const ERASURE_RESULTS = ["erased", "nothing_found"] as const;
/** Days within which an erasure is promised. The job itself runs hourly. */
export const ERASURE_PERIOD_DAYS = 30;

/**
 * A request to erase one candidate's data, raised by an agency admin
 * (the controller) for a candidate reference. Once carried out, only the
 * ID, dates and result remain: the candidate reference is removed.
 * Who asked is in the audit log.
 */
export const erasureRequests = pgTable(
  "erasure_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    candidateRef: uuid("candidate_ref"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    // A London date: the request date plus ERASURE_PERIOD_DAYS.
    dueBy: date("due_by", { mode: "string" }).notNull(),
    erasedAt: timestamp("erased_at", { withTimezone: true }),
    result: varchar("result", { length: 16 }),
  },
  (t) => [
    check("erasure_requests_result_valid", sql`result IS NULL OR ${oneOf("result", ERASURE_RESULTS)}`),
    check("erasure_requests_done_consistent", sql`(erased_at IS NULL) = (result IS NULL)`),
    // Pending: the reference is needed. Done: it is gone.
    check("erasure_requests_ref_only_while_pending", sql`(erased_at IS NULL) = (candidate_ref IS NOT NULL)`),
    uniqueIndex("erasure_requests_one_pending_key")
      .on(t.agencyId, t.candidateRef)
      .where(sql`erased_at IS NULL`),
    index("erasure_requests_agency_idx").on(t.agencyId, t.requestedAt),
  ],
);

/**
 * Phase 7: a short-lived record that an erasure happened, so it can be
 * re-applied if a backup taken before it is ever restored. Holds a keyed
 * code of the agency and candidate reference (never the reference itself)
 * and is deleted a little after backups expire (ADR 011).
 */
export const erasureRestoreCodes = pgTable("erasure_restore_codes", {
  requestId: uuid("request_id")
    .primaryKey()
    .references(() => erasureRequests.id, { onDelete: "cascade" }),
  code: varchar("code", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// ---------------------------------------------------------------------------
// Rate limits (Phase 7, ADR 011)
// ---------------------------------------------------------------------------

/**
 * Fixed-window request counters. The key is a keyed hash (of an IP
 * address, an email address or a link token), never the value itself.
 * Old windows are deleted by the daily retention job.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    bucket: varchar("bucket", { length: 40 }).notNull(),
    keyHash: bytea("key_hash").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.keyHash, t.windowStart] }), index("rate_limits_window_idx").on(t.windowStart)],
);

/**
 * Operations alerts (ADR 013): one row per alert kind, holding only its
 * state. No candidate or agency data. A null firing_since means all clear.
 */
export const opsAlerts = pgTable("ops_alerts", {
  kind: varchar("kind", { length: 40 }).primaryKey(),
  firingSince: timestamp("firing_since", { withTimezone: true }),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
});

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

/**
 * Who did or saw what, and when. Append-only: the app role cannot update or
 * delete rows, and a trigger blocks it for everyone else. Holds IDs and
 * short metadata only, never candidate content. agency_id is null for
 * actions by StickHire staff outside any agency.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    agencyId: uuid("agency_id").references(() => agencies.id),
    // Null for candidate actions (candidates have no user account).
    actorUserId: uuid("actor_user_id").references(() => users.id),
    actorRole: varchar("actor_role", { length: 20 }).notNull(),
    action: varchar("action", { length: 60 }).notNull(),
    targetType: varchar("target_type", { length: 40 }),
    targetId: text("target_id"),
    metadata: jsonb("metadata").$type<Record<string, string | number | boolean | null>>(),
  },
  (t) => [
    check("audit_log_actor_role_valid", oneOf("actor_role", [...USER_ROLES, "candidate", "system"])),
    index("audit_log_agency_time_idx").on(t.agencyId, t.occurredAt),
  ],
);
