-- Security rules and lifecycle functions for Phase 3. Hand-written.

-- ---------------------------------------------------------------------------
-- Agency isolation on the work tables (same rule as 0001_security.sql)
-- ---------------------------------------------------------------------------
ALTER TABLE work_files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON work_files
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE assistant_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON assistant_messages
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE code_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON code_runs
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- What the app may change
-- ---------------------------------------------------------------------------

-- Telemetry and the assistant conversation are a record of what happened:
-- the app adds to them and never edits or deletes them. Deletion happens
-- only through purge_expired_data() below.
REVOKE UPDATE, DELETE, TRUNCATE ON telemetry_events FROM stickhire_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON assistant_messages FROM stickhire_app;
--> statement-breakpoint

-- A run's code snapshot is fixed; the worker only records its result.
REVOKE UPDATE, DELETE, TRUNCATE ON code_runs FROM stickhire_app;
--> statement-breakpoint
GRANT UPDATE (status, pass_count, fail_count, duration_ms, output, finished_at) ON code_runs TO stickhire_app;
--> statement-breakpoint

-- Work files are overwritten by autosave, but never deleted by the app.
REVOKE DELETE, TRUNCATE ON work_files FROM stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Ending sessions whose time is up
-- ---------------------------------------------------------------------------

-- Run every minute by the worker. Ends every session, in any agency, whose
-- deadline passed more than p_grace ago, and returns them so the worker
-- can submit their saved work. It changes nothing else, so it runs with
-- the owner's rights (SECURITY DEFINER) instead of giving the worker a
-- role that bypasses row-level security.
CREATE FUNCTION finalize_expired_sessions(p_now timestamptz, p_grace interval)
  RETURNS TABLE (session_id uuid, agency_id uuid)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE assessment_sessions s
       SET ended_at = s.deadline_at, end_reason = 'time_expired'
     WHERE s.ended_at IS NULL
       AND s.deadline_at IS NOT NULL
       AND s.deadline_at + p_grace < p_now
    RETURNING s.session_id, s.agency_id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION finalize_expired_sessions(timestamptz, interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION finalize_expired_sessions(timestamptz, interval) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Retention (Compliance and Data Protection Framework, "Retention")
-- ---------------------------------------------------------------------------

-- Run daily by the worker. The retention rules live here, in one place:
--   raw telemetry: deleted 90 days after the session ends;
--   work product (files, assistant conversation, runs): deleted after the
--   agency's work_retention_days.
-- Returns how many rows were deleted per agency, for the audit log.
CREATE FUNCTION purge_expired_data(p_now timestamptz)
  RETURNS TABLE (agency_id uuid, telemetry_deleted bigint, work_deleted bigint)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH ended AS (
      SELECT s.session_id, s.agency_id, s.ended_at, a.work_retention_days
        FROM assessment_sessions s
        JOIN agencies a ON a.id = s.agency_id
       WHERE s.ended_at IS NOT NULL
    ),
    t AS (
      DELETE FROM telemetry_events te USING ended e
       WHERE te.session_id = e.session_id AND e.ended_at < p_now - interval '90 days'
      RETURNING te.agency_id
    ),
    w1 AS (
      DELETE FROM work_files x USING ended e
       WHERE x.session_id = e.session_id AND e.ended_at < p_now - make_interval(days => e.work_retention_days)
      RETURNING x.agency_id
    ),
    w2 AS (
      DELETE FROM assistant_messages x USING ended e
       WHERE x.session_id = e.session_id AND e.ended_at < p_now - make_interval(days => e.work_retention_days)
      RETURNING x.agency_id
    ),
    w3 AS (
      DELETE FROM code_runs x USING ended e
       WHERE x.session_id = e.session_id AND e.ended_at < p_now - make_interval(days => e.work_retention_days)
      RETURNING x.agency_id
    ),
    tc AS (SELECT t.agency_id, count(*) AS n FROM t GROUP BY t.agency_id),
    wc AS (
      SELECT w.agency_id, count(*) AS n
        FROM (SELECT agency_id FROM w1 UNION ALL SELECT agency_id FROM w2 UNION ALL SELECT agency_id FROM w3) w
       GROUP BY w.agency_id
    )
    SELECT coalesce(tc.agency_id, wc.agency_id), coalesce(tc.n, 0), coalesce(wc.n, 0)
      FROM tc FULL JOIN wc ON wc.agency_id = tc.agency_id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_expired_data(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_expired_data(timestamptz) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The code run queue
-- ---------------------------------------------------------------------------

-- The code_runs row is the queue: inserting a queued run and queueing it
-- are the same write, so they cannot get out of step. A worker claims the
-- oldest queued run, in any agency, by marking it running. SKIP LOCKED lets
-- several workers claim at once without taking the same run. Runs left
-- "running" by a worker that died are marked as errors first.
CREATE FUNCTION claim_code_run()
  RETURNS TABLE (run_id uuid, agency_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    UPDATE code_runs
       SET status = 'error', output = 'The runner stopped before this run finished.', finished_at = now()
     WHERE status = 'running' AND created_at < now() - interval '5 minutes';

    RETURN QUERY
      UPDATE code_runs r
         SET status = 'running'
       WHERE r.id = (
         SELECT q.id FROM code_runs q
          WHERE q.status = 'queued'
          ORDER BY q.created_at
          FOR UPDATE SKIP LOCKED
          LIMIT 1
       )
      RETURNING r.id, r.agency_id;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION claim_code_run() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION claim_code_run() TO stickhire_app;
