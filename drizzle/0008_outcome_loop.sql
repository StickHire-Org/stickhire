CREATE TABLE "outcome_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"placement_id" uuid NOT NULL,
	"checkpoint" varchar(10) NOT NULL,
	"kind" varchar(10) NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "outcome_prompts_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "outcome_prompts_once_key" UNIQUE("placement_id","checkpoint","kind"),
	CONSTRAINT "outcome_prompts_checkpoint_valid" CHECK (checkpoint IN ('DAY30', 'WINDOW_END')),
	CONSTRAINT "outcome_prompts_kind_valid" CHECK (kind IN ('first', 'reminder'))
);
--> statement-breakpoint
CREATE TABLE "placements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"rebate_window_days" integer NOT NULL,
	"day30_prompt" boolean NOT NULL,
	"window_end_date" date NOT NULL,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "placements_session_key" UNIQUE("session_id"),
	CONSTRAINT "placements_id_agency_key" UNIQUE("id","agency_id"),
	CONSTRAINT "placements_window_range" CHECK (rebate_window_days BETWEEN 1 AND 365),
	CONSTRAINT "placements_window_end_consistent" CHECK (window_end_date = start_date + rebate_window_days)
);
--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "rebate_window_days" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "day30_prompts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD COLUMN "placement_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD COLUMN "recorded_by" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD COLUMN "source" varchar(12) NOT NULL;--> statement-breakpoint
ALTER TABLE "outcome_prompts" ADD CONSTRAINT "outcome_prompts_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcome_prompts" ADD CONSTRAINT "outcome_prompts_placement_fk" FOREIGN KEY ("placement_id","agency_id") REFERENCES "public"."placements"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placements" ADD CONSTRAINT "placements_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placements" ADD CONSTRAINT "placements_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "placements_agency_idx" ON "placements" USING btree ("agency_id");--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD CONSTRAINT "placement_outcomes_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD CONSTRAINT "placement_outcomes_placement_fk" FOREIGN KEY ("placement_id","agency_id") REFERENCES "public"."placements"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "placement_outcomes_placement_idx" ON "placement_outcomes" USING btree ("placement_id","reported_at");--> statement-breakpoint
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_rebate_window_range" CHECK (rebate_window_days BETWEEN 1 AND 365);--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD CONSTRAINT "placement_outcomes_reason_matches_result" CHECK ((result = 'STAYED') = (reason_category IS NULL));--> statement-breakpoint
ALTER TABLE "placement_outcomes" ADD CONSTRAINT "placement_outcomes_source_valid" CHECK (source IN ('app', 'email_link'));