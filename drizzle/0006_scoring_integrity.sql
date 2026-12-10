CREATE TABLE "flag_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flag_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"decision" varchar(12) NOT NULL,
	"note" varchar(500) DEFAULT '' NOT NULL,
	"reviewed_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flag_reviews_decision_valid" CHECK (decision IN ('no_concern', 'follow_up'))
);
--> statement-breakpoint
CREATE TABLE "integrity_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"rule" varchar(20) NOT NULL,
	"rules_version" varchar(20) NOT NULL,
	"evidence" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integrity_flags_session_rule_key" UNIQUE("session_id","rule","rules_version"),
	CONSTRAINT "integrity_flags_id_agency_key" UNIQUE("id","agency_id"),
	CONSTRAINT "integrity_flags_rule_valid" CHECK (rule IN ('paste_ratio', 'typing_rhythm'))
);
--> statement-breakpoint
CREATE TABLE "rubric_marks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"criterion_index" integer NOT NULL,
	"criterion_name" varchar(100) NOT NULL,
	"mark" integer NOT NULL,
	"marked_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rubric_marks_mark_range" CHECK (mark BETWEEN 0 AND 4),
	CONSTRAINT "rubric_marks_criterion_range" CHECK (criterion_index BETWEEN 0 AND 9)
);
--> statement-breakpoint
CREATE TABLE "session_features" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"rules_version" varchar(20) NOT NULL,
	"features" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "work_files" DROP CONSTRAINT "work_files_file_valid";--> statement-breakpoint
ALTER TABLE "flag_reviews" ADD CONSTRAINT "flag_reviews_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flag_reviews" ADD CONSTRAINT "flag_reviews_flag_fk" FOREIGN KEY ("flag_id","agency_id") REFERENCES "public"."integrity_flags"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_flags" ADD CONSTRAINT "integrity_flags_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rubric_marks" ADD CONSTRAINT "rubric_marks_marked_by_users_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rubric_marks" ADD CONSTRAINT "rubric_marks_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_features" ADD CONSTRAINT "session_features_session_fk" FOREIGN KEY ("session_id","agency_id") REFERENCES "public"."assessment_sessions"("session_id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flag_reviews_flag_idx" ON "flag_reviews" USING btree ("flag_id","created_at");--> statement-breakpoint
CREATE INDEX "integrity_flags_agency_idx" ON "integrity_flags" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "rubric_marks_session_idx" ON "rubric_marks" USING btree ("session_id","created_at");--> statement-breakpoint
ALTER TABLE "work_files" ADD CONSTRAINT "work_files_file_valid" CHECK (file IN ('solution', 'tests', 'notes'));