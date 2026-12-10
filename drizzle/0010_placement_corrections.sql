CREATE TABLE "placement_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"placement_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"window_end_date" date NOT NULL,
	"corrected_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "placement_corrections_window_range" CHECK (window_end_date - start_date BETWEEN 1 AND 365)
);
--> statement-breakpoint
ALTER TABLE "outcome_prompts" DROP CONSTRAINT "outcome_prompts_once_key";--> statement-breakpoint
ALTER TABLE "outcome_prompts" ADD COLUMN "due_date" date;--> statement-breakpoint
-- Emails sent before this column existed: their checkpoint's date, from the placement.
UPDATE "outcome_prompts" q SET "due_date" = CASE q.checkpoint WHEN 'DAY30' THEN p.start_date + 30 ELSE p.window_end_date END
  FROM "placements" p WHERE p.id = q.placement_id;--> statement-breakpoint
ALTER TABLE "outcome_prompts" ALTER COLUMN "due_date" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "placement_corrections" ADD CONSTRAINT "placement_corrections_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_corrections" ADD CONSTRAINT "placement_corrections_placement_fk" FOREIGN KEY ("placement_id","agency_id") REFERENCES "public"."placements"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "placement_corrections_placement_idx" ON "placement_corrections" USING btree ("placement_id","created_at");--> statement-breakpoint
ALTER TABLE "outcome_prompts" ADD CONSTRAINT "outcome_prompts_once_key" UNIQUE("placement_id","checkpoint","kind","due_date");