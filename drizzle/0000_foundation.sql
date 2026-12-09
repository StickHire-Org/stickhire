CREATE TABLE "agencies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(200) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"assessment_id" uuid NOT NULL,
	"candidate_ref" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"session_id" uuid,
	"resume_hash" "bytea",
	"revoked_at" timestamp with time zone,
	CONSTRAINT "assessment_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "assessment_links_session_id_unique" UNIQUE("session_id"),
	CONSTRAINT "assessment_links_started_consistent" CHECK ((started_at IS NULL AND session_id IS NULL AND resume_hash IS NULL) OR (started_at IS NOT NULL AND session_id IS NOT NULL AND resume_hash IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "assessment_sessions" (
	"session_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"candidate_ref" uuid NOT NULL,
	"assessment_id" uuid NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"client_summary" text,
	CONSTRAINT "assessment_sessions_session_agency_key" UNIQUE("session_id","agency_id")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"agency_id" uuid,
	"actor_user_id" uuid,
	"actor_role" varchar(20) NOT NULL,
	"action" varchar(60) NOT NULL,
	"target_type" varchar(40),
	"target_id" text,
	"metadata" jsonb,
	CONSTRAINT "audit_log_actor_role_valid" CHECK (actor_role IN ('agency_admin', 'recruiter', 'stickhire_staff', 'candidate', 'system'))
);
--> statement-breakpoint
CREATE TABLE "auth_accounts" (
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"refresh_token" text,
	"access_token" text,
	"expires_at" integer,
	"token_type" text,
	"scope" text,
	"id_token" text,
	"session_state" text,
	CONSTRAINT "auth_accounts_provider_provider_account_id_pk" PRIMARY KEY("provider","provider_account_id")
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"session_token" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "placement_outcomes" (
	"outcome_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid,
	"agency_id" uuid NOT NULL,
	"checkpoint" varchar(10) NOT NULL,
	"result" varchar(12) NOT NULL,
	"reason_category" varchar(20),
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "placement_outcomes_checkpoint_valid" CHECK (checkpoint IN ('DAY30', 'WINDOW_END')),
	CONSTRAINT "placement_outcomes_result_valid" CHECK (result IN ('STAYED', 'LEFT', 'REBATE')),
	CONSTRAINT "placement_outcomes_reason_valid" CHECK (reason_category IS NULL OR reason_category IN ('skills', 'fit', 'left_for_other_offer', 'client_change', 'other'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_events" (
	"event_time" timestamp with time zone NOT NULL,
	"session_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"event_type" varchar(20) NOT NULL,
	"key_category" varchar(10),
	"dwell_ms" integer,
	"flight_ms" integer,
	"payload_size" integer,
	"area" varchar(20),
	CONSTRAINT "telemetry_events_type_valid" CHECK (event_type IN ('KEY', 'PASTE', 'FOCUS', 'RUN', 'TEST_RESULT', 'ASSISTANT')),
	CONSTRAINT "telemetry_events_key_category_valid" CHECK (key_category IS NULL OR key_category IN ('letter', 'digit', 'symbol', 'delete', 'enter', 'other')),
	CONSTRAINT "telemetry_events_area_valid" CHECK (area IS NULL OR area IN ('editor', 'assistant', 'notes', 'unknown')),
	CONSTRAINT "telemetry_events_non_negative" CHECK (coalesce(dwell_ms, 0) >= 0 AND coalesce(flight_ms, 0) >= 0 AND coalesce(payload_size, 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(200),
	"email" varchar(320) NOT NULL,
	"email_verified" timestamp with time zone,
	"image" text,
	"agency_id" uuid,
	"role" varchar(20) NOT NULL,
	"deactivated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_role_valid" CHECK (role IN ('agency_admin', 'recruiter', 'stickhire_staff')),
	CONSTRAINT "users_email_lowercase" CHECK (email = lower(email)),
	CONSTRAINT "users_agency_matches_role" CHECK ((role = 'stickhire_staff' AND agency_id IS NULL) OR (role <> 'stickhire_staff' AND agency_id IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "verification_tokens" (
	"identifier" text NOT NULL,
	"token" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	CONSTRAINT "verification_tokens_identifier_token_pk" PRIMARY KEY("identifier","token")
);
--> statement-breakpoint
ALTER TABLE "assessment_links" ADD CONSTRAINT "assessment_links_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_links" ADD CONSTRAINT "assessment_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_links" ADD CONSTRAINT "assessment_links_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD CONSTRAINT "placement_outcomes_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD CONSTRAINT "placement_outcomes_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assessment_links_agency_idx" ON "assessment_links" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "assessment_sessions_agency_idx" ON "assessment_sessions" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "audit_log_agency_time_idx" ON "audit_log" USING btree ("agency_id","occurred_at");--> statement-breakpoint
CREATE INDEX "placement_outcomes_agency_idx" ON "placement_outcomes" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "telemetry_events_session_time_idx" ON "telemetry_events" USING btree ("session_id","event_time");--> statement-breakpoint
CREATE INDEX "telemetry_events_time_idx" ON "telemetry_events" USING btree ("event_time");--> statement-breakpoint
CREATE INDEX "users_agency_idx" ON "users" USING btree ("agency_id");