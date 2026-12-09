CREATE TABLE "assistant_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sender" varchar(10) NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_messages_sender_valid" CHECK (sender IN ('candidate', 'assistant'))
);
--> statement-breakpoint
CREATE TABLE "code_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"kind" varchar(12) NOT NULL,
	"status" varchar(12) DEFAULT 'queued' NOT NULL,
	"solution" text NOT NULL,
	"tests" text NOT NULL,
	"pass_count" integer,
	"fail_count" integer,
	"duration_ms" integer,
	"output" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "code_runs_kind_valid" CHECK (kind IN ('candidate', 'submission')),
	CONSTRAINT "code_runs_status_valid" CHECK (status IN ('queued', 'running', 'passed', 'failed', 'error', 'timeout'))
);
--> statement-breakpoint
CREATE TABLE "work_files" (
	"session_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"file" varchar(20) NOT NULL,
	"content" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_files_session_id_file_pk" PRIMARY KEY("session_id","file"),
	CONSTRAINT "work_files_file_valid" CHECK (file IN ('solution', 'tests'))
);
--> statement-breakpoint
ALTER TABLE "telemetry_events" DROP CONSTRAINT "telemetry_events_non_negative";--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "deadline_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "end_reason" varchar(20);--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD COLUMN "language" varchar(20) DEFAULT 'python' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD COLUMN "starter_code" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD COLUMN "starter_tests" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD COLUMN "hidden_tests" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "focus_state" varchar(10);--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "run_status" varchar(12);--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "pass_count" integer;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "fail_count" integer;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "assistant_action" varchar(10);--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_runs" ADD CONSTRAINT "code_runs_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_files" ADD CONSTRAINT "work_files_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_messages_session_idx" ON "assistant_messages" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "code_runs_session_idx" ON "code_runs" USING btree ("session_id","created_at");--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_end_reason_valid" CHECK (end_reason IS NULL OR end_reason IN ('submitted', 'time_expired'));--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_ended_consistent" CHECK ((ended_at IS NULL) = (end_reason IS NULL));--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD CONSTRAINT "task_template_versions_language_valid" CHECK (language IN ('python', 'javascript'));--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_focus_state_valid" CHECK (focus_state IS NULL OR focus_state IN ('hidden', 'visible'));--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_run_status_valid" CHECK (run_status IS NULL OR run_status IN ('passed', 'failed', 'error', 'timeout'));--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_assistant_action_valid" CHECK (assistant_action IS NULL OR assistant_action IN ('prompt', 'reply', 'insert'));--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_non_negative" CHECK (coalesce(dwell_ms, 0) >= 0 AND coalesce(flight_ms, 0) >= 0 AND coalesce(payload_size, 0) >= 0 AND coalesce(duration_ms, 0) >= 0 AND coalesce(pass_count, 0) >= 0 AND coalesce(fail_count, 0) >= 0);