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
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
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

export const OUTCOME_CHECKPOINTS = ["DAY30", "WINDOW_END"] as const;
export const OUTCOME_RESULTS = ["STAYED", "LEFT", "REBATE"] as const;
export const OUTCOME_REASONS = ["skills", "fit", "left_for_other_offer", "client_change", "other"] as const;

// ---------------------------------------------------------------------------
// Agencies and staff
// ---------------------------------------------------------------------------

/** A recruitment agency: the data controller for its assessments. */
export const agencies = pgTable("agencies", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 200 }).notNull(),
  createdAt: createdAt(),
});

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
// Assessments (from the data schema document)
// ---------------------------------------------------------------------------

/**
 * One candidate's assessment session. assessment_id is the role simulation
 * version; its table arrives in Phase 2, which adds the foreign key.
 */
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
  },
  (t) => [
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
  },
  (t) => [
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
      sql`coalesce(dwell_ms, 0) >= 0 AND coalesce(flight_ms, 0) >= 0 AND coalesce(payload_size, 0) >= 0`,
    ),
    index("telemetry_events_session_time_idx").on(t.sessionId, t.eventTime),
    // Supports the 90-day retention delete.
    index("telemetry_events_time_idx").on(t.eventTime),
  ],
);

/** What happened after a placement, reported by the agency. */
export const placementOutcomes = pgTable(
  "placement_outcomes",
  {
    outcomeId: uuid("outcome_id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id"),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id),
    checkpoint: varchar("checkpoint", { length: 10 }).notNull(),
    result: varchar("result", { length: 12 }).notNull(),
    reasonCategory: varchar("reason_category", { length: 20 }),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "placement_outcomes_session_fk",
      columns: [t.sessionId, t.agencyId],
      foreignColumns: [assessmentSessions.sessionId, assessmentSessions.agencyId],
    }),
    check("placement_outcomes_checkpoint_valid", oneOf("checkpoint", OUTCOME_CHECKPOINTS)),
    check("placement_outcomes_result_valid", oneOf("result", OUTCOME_RESULTS)),
    check(
      "placement_outcomes_reason_valid",
      sql`reason_category IS NULL OR ${oneOf("reason_category", OUTCOME_REASONS)}`,
    ),
    index("placement_outcomes_agency_idx").on(t.agencyId),
  ],
);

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
