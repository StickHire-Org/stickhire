CREATE TABLE "assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"job_role_id" uuid NOT NULL,
	"template_version_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "assessments_id_agency_key" UNIQUE("id","agency_id")
);
--> statement-breakpoint
CREATE TABLE "job_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "job_roles_id_agency_key" UNIQUE("id","agency_id")
);
--> statement-breakpoint
CREATE TABLE "task_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"instructions" text NOT NULL,
	"time_limit_minutes" integer DEFAULT 30 NOT NULL,
	"assistant_enabled" boolean DEFAULT true NOT NULL,
	"rubric" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_template_versions_template_version_key" UNIQUE("template_id","version"),
	CONSTRAINT "task_template_versions_id_agency_key" UNIQUE("id","agency_id"),
	CONSTRAINT "task_template_versions_version_positive" CHECK (version >= 1),
	CONSTRAINT "task_template_versions_time_limit_range" CHECK (time_limit_minutes BETWEEN 5 AND 240),
	CONSTRAINT "task_template_versions_rubric_is_array" CHECK (jsonb_typeof(rubric) = 'array')
);
--> statement-breakpoint
CREATE TABLE "task_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"name" varchar(200) NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_templates_id_agency_key" UNIQUE("id","agency_id")
);
--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "privacy_contact_email" varchar(320);--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "work_retention_days" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_links" ADD COLUMN "timing_signals_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "notice_version" varchar(40) NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "notice_acknowledged_at" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD COLUMN "timing_signals_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_job_role_fk" FOREIGN KEY ("job_role_id","agency_id") REFERENCES "public"."job_roles"("id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_template_version_fk" FOREIGN KEY ("template_version_id","agency_id") REFERENCES "public"."task_template_versions"("id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD CONSTRAINT "task_template_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_template_versions" ADD CONSTRAINT "task_template_versions_template_fk" FOREIGN KEY ("template_id","agency_id") REFERENCES "public"."task_templates"("id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_templates" ADD CONSTRAINT "task_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assessments_job_role_idx" ON "assessments" USING btree ("job_role_id");--> statement-breakpoint
CREATE INDEX "job_roles_agency_idx" ON "job_roles" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "task_templates_agency_idx" ON "task_templates" USING btree ("agency_id");--> statement-breakpoint
ALTER TABLE "assessment_links" ADD CONSTRAINT "assessment_links_assessment_fk" FOREIGN KEY ("assessment_id","agency_id") REFERENCES "public"."assessments"("id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_sessions" ADD CONSTRAINT "assessment_sessions_assessment_fk" FOREIGN KEY ("assessment_id","agency_id") REFERENCES "public"."assessments"("id","agency_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assessment_links_assessment_idx" ON "assessment_links" USING btree ("assessment_id");--> statement-breakpoint
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_work_retention_range" CHECK (work_retention_days BETWEEN 1 AND 365);