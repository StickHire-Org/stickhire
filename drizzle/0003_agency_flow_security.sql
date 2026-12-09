-- Security rules for the Phase 2 tables. Hand-written.

-- Agency isolation on the new tables (same rule as 0001_security.sql).
ALTER TABLE job_roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON job_roles
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE task_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON task_templates
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE task_template_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON task_template_versions
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE assessments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON assessments
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

-- Template versions never change once written: candidates on the same
-- assessment must all be scored against the same task. Editing a template
-- writes a new version instead.
REVOKE UPDATE, DELETE, TRUNCATE ON task_template_versions FROM stickhire_app;
--> statement-breakpoint

-- An assessment's job role and template version are fixed. The app may
-- only close it.
REVOKE UPDATE ON assessments FROM stickhire_app;
--> statement-breakpoint
GRANT UPDATE (closed_at) ON assessments TO stickhire_app;
--> statement-breakpoint

-- Agency admins can change their agency's settings, and nothing else about
-- the agency row (not its name or id).
REVOKE UPDATE ON agencies FROM stickhire_app;
--> statement-breakpoint
GRANT UPDATE (privacy_contact_email, work_retention_days) ON agencies TO stickhire_app;
--> statement-breakpoint
CREATE POLICY agency_update_own ON agencies FOR UPDATE
  USING (id = current_agency_id())
  WITH CHECK (id = current_agency_id());
