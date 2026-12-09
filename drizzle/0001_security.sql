-- Security rules that the ORM schema cannot express. Hand-written.
--
-- 1. Row-level security keeps each agency's rows invisible to every other
--    agency, even if an application query forgets its WHERE clause.
-- 2. The audit log is append-only.
-- 3. A candidate link can be looked up by its token hash before the
--    agency is known, through one narrow function.

-- ---------------------------------------------------------------------------
-- 1. Agency isolation
-- ---------------------------------------------------------------------------

-- The application sets app.agency_id at the start of each transaction
-- (see src/db/agency-scope.ts). Outside a transaction that set it, this
-- returns NULL, and NULL never equals any agency_id, so no rows match.
CREATE FUNCTION current_agency_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.agency_id', true), '')::uuid $$;
--> statement-breakpoint

-- The app can see only the agency in context. Agencies are created by
-- StickHire staff through scripts/create-agency.ts, which runs as the owner.
ALTER TABLE agencies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON agencies FOR SELECT
  USING (id = current_agency_id());
--> statement-breakpoint

ALTER TABLE assessment_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON assessment_sessions
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

ALTER TABLE assessment_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON assessment_links
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

ALTER TABLE telemetry_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON telemetry_events
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

ALTER TABLE placement_outcomes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON placement_outcomes
  USING (agency_id = current_agency_id())
  WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Audit log: append-only
-- ---------------------------------------------------------------------------

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- An agency reads only its own entries.
CREATE POLICY audit_read_own_agency ON audit_log FOR SELECT
  USING (agency_id = current_agency_id());
--> statement-breakpoint
-- Entries are written for the agency in the current context, or with no
-- agency when there is no context (StickHire staff, system jobs).
CREATE POLICY audit_insert_current_agency ON audit_log FOR INSERT
  WITH CHECK (agency_id IS NOT DISTINCT FROM current_agency_id());
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM stickhire_app;
--> statement-breakpoint
-- The trigger also stops the owner role from editing history by accident.
CREATE FUNCTION audit_log_block_changes() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_changes();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Candidate link lookup
-- ---------------------------------------------------------------------------

-- A candidate has no account, so the agency is unknown until the link is
-- found. This function runs with the owner's rights (SECURITY DEFINER) and
-- returns only the link id and agency id, and only to a caller who already
-- holds the token. The app then sets the agency context and continues
-- under the normal row-level security.
CREATE FUNCTION find_assessment_link(p_token_hash bytea)
  RETURNS TABLE (link_id uuid, agency_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT id, agency_id FROM assessment_links WHERE token_hash = p_token_hash $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION find_assessment_link(bytea) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION find_assessment_link(bytea) TO stickhire_app;
