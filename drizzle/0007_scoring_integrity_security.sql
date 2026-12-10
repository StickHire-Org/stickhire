-- Security rules for the Phase 4 scoring and integrity tables. Hand-written.

-- ---------------------------------------------------------------------------
-- Agency isolation (same rule as 0001_security.sql)
-- ---------------------------------------------------------------------------
ALTER TABLE session_features ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON session_features
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE integrity_flags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON integrity_flags
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE flag_reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON flag_reviews
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE rubric_marks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON rubric_marks
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- What the app may change: nothing, once written
-- ---------------------------------------------------------------------------

-- Features and flags are worked out once, by fixed versioned rules. The
-- app writes them and never edits or deletes them.
REVOKE UPDATE, DELETE, TRUNCATE ON session_features FROM stickhire_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON integrity_flags FROM stickhire_app;
--> statement-breakpoint

-- People's decisions are a history: changing a mark or a flag decision
-- adds a row, and nothing is overwritten. There is no trigger as on
-- audit_log, so that deleting a session (erasure, Phase 6) can still
-- remove its marks and reviews by cascade.
REVOKE UPDATE, DELETE, TRUNCATE ON flag_reviews FROM stickhire_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON rubric_marks FROM stickhire_app;
