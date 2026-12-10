CREATE TABLE "calibration_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_code" varchar(64) NOT NULL,
	"rules_version" varchar(20) NOT NULL,
	"work_band" varchar(16) NOT NULL,
	"ai_band" varchar(16) NOT NULL,
	"outcome" varchar(12) NOT NULL,
	"reason_category" varchar(20),
	CONSTRAINT "calibration_records_agency_code_format" CHECK (agency_code ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "calibration_records_work_band_valid" CHECK (work_band IN ('0-24', '25-49', '50-74', '75-100', 'incomplete')),
	CONSTRAINT "calibration_records_ai_band_valid" CHECK (ai_band IN ('0-24', '25-49', '50-74', '75-100', 'not_applicable')),
	CONSTRAINT "calibration_records_outcome_valid" CHECK (outcome IN ('STAYED', 'LEFT', 'REBATE')),
	CONSTRAINT "calibration_records_reason_valid" CHECK (reason_category IS NULL OR reason_category IN ('skills', 'fit', 'left_for_other_offer', 'client_change', 'other')),
	CONSTRAINT "calibration_records_reason_matches_outcome" CHECK ((outcome = 'STAYED') = (reason_category IS NULL))
);
--> statement-breakpoint
CREATE TABLE "erasure_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"candidate_ref" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_by" date NOT NULL,
	"erased_at" timestamp with time zone,
	"result" varchar(16),
	CONSTRAINT "erasure_requests_result_valid" CHECK (result IS NULL OR result IN ('erased', 'nothing_found')),
	CONSTRAINT "erasure_requests_done_consistent" CHECK ((erased_at IS NULL) = (result IS NULL)),
	CONSTRAINT "erasure_requests_ref_only_while_pending" CHECK ((erased_at IS NULL) = (candidate_ref IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "pooling_settings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pooling_settings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"min_agencies" integer NOT NULL,
	"min_placements" integer NOT NULL,
	"min_per_band" integer NOT NULL,
	"min_reports_given_percent" integer NOT NULL,
	"max_agency_share_percent" integer NOT NULL,
	"copy_after_days" integer NOT NULL,
	"changed_by" uuid,
	"reason" varchar(300) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pooling_settings_min_agencies_floor" CHECK (min_agencies BETWEEN 5 AND 1000),
	CONSTRAINT "pooling_settings_min_placements_floor" CHECK (min_placements BETWEEN 30 AND 100000),
	CONSTRAINT "pooling_settings_min_per_band_floor" CHECK (min_per_band BETWEEN 5 AND 10000),
	CONSTRAINT "pooling_settings_reports_given_floor" CHECK (min_reports_given_percent BETWEEN 70 AND 100),
	CONSTRAINT "pooling_settings_agency_share_ceiling" CHECK (max_agency_share_percent BETWEEN 1 AND 40),
	CONSTRAINT "pooling_settings_copy_after_floor" CHECK (copy_after_days BETWEEN 30 AND 365)
);
--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "assessment_retention_months" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN "copied" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pooling_settings" ADD CONSTRAINT "pooling_settings_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "erasure_requests_one_pending_key" ON "erasure_requests" USING btree ("agency_id","candidate_ref") WHERE erased_at IS NULL;--> statement-breakpoint
CREATE INDEX "erasure_requests_agency_idx" ON "erasure_requests" USING btree ("agency_id","requested_at");--> statement-breakpoint
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_assessment_retention_range" CHECK (assessment_retention_months BETWEEN 12 AND 60);