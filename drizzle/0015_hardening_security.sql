-- Phase 7 (ADR 011): hardening. Hand-written.

-- ---------------------------------------------------------------------------
-- Rate limits: not agency data and holds only keyed hashes. The app reads
-- and writes its own counters; the retention job deletes old windows.
-- ---------------------------------------------------------------------------
REVOKE TRUNCATE ON rate_limits FROM stickhire_app;
--> statement-breakpoint

-- Erasure restore codes: written and read only through the functions below.
REVOKE ALL ON erasure_restore_codes FROM stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Claiming sandbox runs, with recovery and a cap per agency.
--
-- A run still "running" 5 minutes after it was claimed lost its runner.
-- A submission run (the hidden tests that feed the score) is queued
-- again, up to 3 attempts in all; anything else is marked as an error.
-- The worker ignores a late result from an old claim (it checks the
-- attempt number), so a run is never scored twice.
--
-- An agency with p_max_per_agency runs already running waits, so one
-- agency cannot fill every runner. Claims are serialised by a
-- transaction lock, which makes the cap exact.
-- ---------------------------------------------------------------------------
DROP FUNCTION claim_code_run();
--> statement-breakpoint
CREATE FUNCTION claim_code_run(p_max_per_agency integer)
  RETURNS TABLE (run_id uuid, agency_id uuid, attempt integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('claim_code_run'));

    UPDATE code_runs
       SET status = 'queued', claimed_at = NULL
     WHERE status = 'running' AND kind = 'submission' AND attempts < 3
       AND coalesce(claimed_at, created_at) < now() - interval '5 minutes';

    UPDATE code_runs
       SET status = 'error', output = 'The runner stopped before this run finished.', finished_at = now()
     WHERE status = 'running' AND coalesce(claimed_at, created_at) < now() - interval '5 minutes';

    RETURN QUERY
      UPDATE code_runs r
         SET status = 'running', claimed_at = now(), attempts = r.attempts + 1
       WHERE r.id = (
         SELECT q.id FROM code_runs q
          WHERE q.status = 'queued'
            AND (SELECT count(*) FROM code_runs x WHERE x.agency_id = q.agency_id AND x.status = 'running') < p_max_per_agency
          ORDER BY q.created_at
          FOR UPDATE SKIP LOCKED
          LIMIT 1
       )
      RETURNING r.id, r.agency_id, r.attempts;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION claim_code_run(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION claim_code_run(integer) TO stickhire_app;
--> statement-breakpoint

-- Ended sessions with no scoring features and no hidden-test run still to
-- come: the worker stopped at the wrong moment. The worker works their
-- features out again; storing them is safe to repeat.
CREATE FUNCTION sessions_needing_scores(p_now timestamptz)
  RETURNS TABLE (session_id uuid, agency_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.session_id, s.agency_id FROM assessment_sessions s
     WHERE s.ended_at < p_now - interval '2 minutes'
       AND NOT EXISTS (SELECT 1 FROM session_features f WHERE f.session_id = s.session_id)
       AND NOT EXISTS (
         SELECT 1 FROM code_runs r
          WHERE r.session_id = s.session_id AND r.kind = 'submission' AND r.status IN ('queued', 'running'))
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sessions_needing_scores(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sessions_needing_scores(timestamptz) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Erasure, split so it can be re-applied after a backup is restored.
-- erase_candidate_records() is the deletion from 0013, for one agency and
-- candidate reference; audit entries are re-pointed at p_request.
-- ---------------------------------------------------------------------------
CREATE FUNCTION erase_candidate_records(p_agency uuid, p_ref uuid, p_request uuid)
  RETURNS TABLE (counts jsonb, pooled_copy_made boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_sessions uuid[];
    v_links uuid[];
    v_placements uuid[];
    v_flags uuid[];
    v_copied boolean;
    v_counts jsonb;
    v_unlinked bigint;
  BEGIN
    SELECT coalesce(array_agg(s.session_id), '{}') INTO v_sessions
      FROM assessment_sessions s WHERE s.agency_id = p_agency AND s.candidate_ref = p_ref;
    SELECT coalesce(array_agg(l.id), '{}') INTO v_links
      FROM assessment_links l WHERE l.agency_id = p_agency AND l.candidate_ref = p_ref;
    SELECT coalesce(array_agg(p.id), '{}'), coalesce(bool_or(p.copied), false) INTO v_placements, v_copied
      FROM placements p WHERE p.session_id = ANY(v_sessions);
    SELECT coalesce(array_agg(f.id), '{}') INTO v_flags
      FROM integrity_flags f WHERE f.session_id = ANY(v_sessions);

    v_counts := jsonb_build_object(
      'assessment_links', cardinality(v_links),
      'assessment_sessions', cardinality(v_sessions),
      'telemetry_events', (SELECT count(*) FROM telemetry_events x WHERE x.session_id = ANY(v_sessions)),
      'work_files', (SELECT count(*) FROM work_files x WHERE x.session_id = ANY(v_sessions)),
      'assistant_messages', (SELECT count(*) FROM assistant_messages x WHERE x.session_id = ANY(v_sessions)),
      'code_runs', (SELECT count(*) FROM code_runs x WHERE x.session_id = ANY(v_sessions)),
      'session_features', (SELECT count(*) FROM session_features x WHERE x.session_id = ANY(v_sessions)),
      'integrity_flags', cardinality(v_flags),
      'flag_reviews', (SELECT count(*) FROM flag_reviews x WHERE x.flag_id = ANY(v_flags)),
      'rubric_marks', (SELECT count(*) FROM rubric_marks x WHERE x.session_id = ANY(v_sessions)),
      'placements', cardinality(v_placements),
      'placement_corrections', (SELECT count(*) FROM placement_corrections x WHERE x.placement_id = ANY(v_placements)),
      'outcome_prompts', (SELECT count(*) FROM outcome_prompts x WHERE x.placement_id = ANY(v_placements)),
      'placement_outcomes', (SELECT count(*) FROM placement_outcomes x WHERE x.placement_id = ANY(v_placements))
    );

    DELETE FROM placements x WHERE x.id = ANY(v_placements);
    DELETE FROM assessment_links x WHERE x.id = ANY(v_links);
    DELETE FROM assessment_sessions x WHERE x.session_id = ANY(v_sessions);

    PERFORM set_config('stickhire.audit_maintenance', 'on', true);
    UPDATE audit_log a SET target_type = 'erasure_request', target_id = p_request::text
     WHERE a.agency_id = p_agency
       AND ((a.target_type = 'assessment_session' AND a.target_id = ANY(v_sessions::text[]))
         OR (a.target_type = 'assessment_link' AND a.target_id = ANY(v_links::text[]))
         OR (a.target_type = 'placement' AND a.target_id = ANY(v_placements::text[]))
         OR (a.target_type = 'integrity_flag' AND a.target_id = ANY(v_flags::text[])));
    GET DIAGNOSTICS v_unlinked = ROW_COUNT;
    PERFORM set_config('stickhire.audit_maintenance', 'off', true);

    counts := v_counts || jsonb_build_object('audit_entries_unlinked', v_unlinked);
    pooled_copy_made := v_copied;
    RETURN NEXT;
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION erase_candidate_records(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint

-- As in 0013, but through erase_candidate_records(), and it also returns
-- the candidate reference, in memory only, so the app can make the
-- short-lived restore code before the reference is gone.
DROP FUNCTION process_erasure_requests(timestamptz);
--> statement-breakpoint
CREATE FUNCTION process_erasure_requests(p_now timestamptz)
  RETURNS TABLE (request_id uuid, agency_id uuid, candidate_ref uuid, result varchar, counts jsonb, pooled_copy_made boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    e record;
    v_result varchar;
  BEGIN
    FOR r IN
      SELECT x.id, x.agency_id, x.candidate_ref FROM erasure_requests x
       WHERE x.erased_at IS NULL ORDER BY x.requested_at FOR UPDATE SKIP LOCKED
    LOOP
      SELECT * INTO e FROM erase_candidate_records(r.agency_id, r.candidate_ref, r.id);
      v_result := CASE WHEN (e.counts->>'assessment_links')::int + (e.counts->>'assessment_sessions')::int = 0
                       THEN 'nothing_found' ELSE 'erased' END;
      UPDATE erasure_requests x SET candidate_ref = NULL, erased_at = p_now, result = v_result WHERE x.id = r.id;
      request_id := r.id;
      agency_id := r.agency_id;
      candidate_ref := r.candidate_ref;
      result := v_result;
      counts := e.counts;
      pooled_copy_made := e.pooled_copy_made;
      RETURN NEXT;
    END LOOP;
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION process_erasure_requests(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION process_erasure_requests(timestamptz) TO stickhire_app;
--> statement-breakpoint

CREATE FUNCTION record_erasure_restore_code(p_request uuid, p_code varchar, p_expires timestamptz) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    INSERT INTO erasure_restore_codes (request_id, code, expires_at) VALUES (p_request, p_code, p_expires)
    ON CONFLICT (request_id) DO NOTHING
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION record_erasure_restore_code(uuid, varchar, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record_erasure_restore_code(uuid, varchar, timestamptz) TO stickhire_app;
--> statement-breakpoint

-- For the restore runbook: the unexpired codes with their requests' dates,
-- exported before a restore and re-applied after it.
CREATE FUNCTION export_erasure_restore_codes(p_now timestamptz)
  RETURNS TABLE (request_id uuid, agency_id uuid, requested_at timestamptz, due_by date, erased_at timestamptz,
                 result varchar, code varchar, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT e.id, e.agency_id, e.requested_at, e.due_by, e.erased_at, e.result, c.code, c.expires_at
      FROM erasure_restore_codes c JOIN erasure_requests e ON e.id = c.request_id
     WHERE c.expires_at >= p_now
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION export_erasure_restore_codes(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION export_erasure_restore_codes(timestamptz) TO stickhire_app;
--> statement-breakpoint

-- After a restore: erases one candidate again, and puts back the finished
-- request and its code if the restored copy predates them.
CREATE FUNCTION reapply_erasure(p_request uuid, p_agency uuid, p_ref uuid, p_requested_at timestamptz, p_due_by date,
                                p_erased_at timestamptz, p_code varchar, p_expires timestamptz)
  RETURNS TABLE (counts jsonb, pooled_copy_made boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    DELETE FROM erasure_requests x WHERE x.id = p_request AND x.erased_at IS NULL;
    INSERT INTO erasure_requests (id, agency_id, candidate_ref, requested_at, due_by, erased_at, result)
      VALUES (p_request, p_agency, NULL, p_requested_at, p_due_by, p_erased_at, 'erased')
      ON CONFLICT (id) DO NOTHING;
    -- Any other pending request for the same person is covered by this one.
    DELETE FROM erasure_requests x WHERE x.agency_id = p_agency AND x.candidate_ref = p_ref AND x.erased_at IS NULL;
    INSERT INTO erasure_restore_codes (request_id, code, expires_at) VALUES (p_request, p_code, p_expires)
      ON CONFLICT (request_id) DO NOTHING;
    RETURN QUERY SELECT * FROM erase_candidate_records(p_agency, p_ref, p_request);
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION reapply_erasure(uuid, uuid, uuid, timestamptz, date, timestamptz, varchar, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION reapply_erasure(uuid, uuid, uuid, timestamptz, date, timestamptz, varchar, timestamptz) TO stickhire_app;
--> statement-breakpoint

-- Restoring a finished request needs its codes back too.
CREATE FUNCTION restore_erasure_code(p_request uuid, p_agency uuid, p_requested_at timestamptz, p_due_by date,
                                     p_erased_at timestamptz, p_result varchar, p_code varchar, p_expires timestamptz)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    INSERT INTO erasure_requests (id, agency_id, candidate_ref, requested_at, due_by, erased_at, result)
      VALUES (p_request, p_agency, NULL, p_requested_at, p_due_by, p_erased_at, p_result)
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO erasure_restore_codes (request_id, code, expires_at) VALUES (p_request, p_code, p_expires)
      ON CONFLICT (request_id) DO NOTHING;
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION restore_erasure_code(uuid, uuid, timestamptz, date, timestamptz, varchar, varchar, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION restore_erasure_code(uuid, uuid, timestamptz, date, timestamptz, varchar, varchar, timestamptz) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Retention, as in 0013, plus expired erasure restore codes and rate-limit
-- windows older than a day (reported with no agency).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION purge_expired_data(p_now timestamptz, p_wait_for_copy boolean)
  RETURNS TABLE (agency_id uuid, kind varchar, deleted bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_today date := (p_now AT TIME ZONE 'Europe/London')::date;
    v_sessions uuid[];
  BEGIN
    RETURN QUERY
      WITH d AS (
        DELETE FROM telemetry_events x USING assessment_sessions s
         WHERE x.session_id = s.session_id AND s.ended_at < p_now - interval '90 days'
        RETURNING x.agency_id
      ) SELECT d.agency_id, 'telemetry'::varchar, count(*) FROM d GROUP BY d.agency_id;

    RETURN QUERY
      WITH ended AS (
        SELECT s.session_id FROM assessment_sessions s JOIN agencies a ON a.id = s.agency_id
         WHERE s.ended_at < p_now - make_interval(days => a.work_retention_days)
      ),
      w1 AS (DELETE FROM work_files x USING ended e WHERE x.session_id = e.session_id RETURNING x.agency_id),
      w2 AS (DELETE FROM assistant_messages x USING ended e WHERE x.session_id = e.session_id RETURNING x.agency_id),
      w3 AS (DELETE FROM code_runs x USING ended e WHERE x.session_id = e.session_id RETURNING x.agency_id),
      w AS (SELECT w1.agency_id FROM w1 UNION ALL SELECT w2.agency_id FROM w2 UNION ALL SELECT w3.agency_id FROM w3)
      SELECT w.agency_id, 'work'::varchar, count(*) FROM w GROUP BY w.agency_id;

    RETURN QUERY
      WITH d AS (
        DELETE FROM placements x USING placement_dates pd
         WHERE pd.placement_id = x.id
           AND pd.window_end_date + interval '12 months' < v_today
           AND NOT (p_wait_for_copy AND NOT x.copied
                    AND EXISTS (SELECT 1 FROM placement_final_outcomes f WHERE f.placement_id = x.id))
        RETURNING x.agency_id
      ) SELECT d.agency_id, 'placements'::varchar, count(*) FROM d GROUP BY d.agency_id;

    SELECT coalesce(array_agg(s.session_id), '{}') INTO v_sessions
      FROM assessment_sessions s JOIN agencies a ON a.id = s.agency_id
     WHERE s.ended_at < p_now - make_interval(months => a.assessment_retention_months)
       AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.session_id = s.session_id);

    RETURN QUERY
      WITH d AS (
        DELETE FROM assessment_links x
         WHERE x.session_id = ANY(v_sessions)
            OR (x.session_id IS NULL AND x.expires_at < p_now - interval '90 days')
        RETURNING x.agency_id
      ) SELECT d.agency_id, 'links'::varchar, count(*) FROM d GROUP BY d.agency_id;

    RETURN QUERY
      WITH d AS (
        DELETE FROM assessment_sessions x
         WHERE x.session_id = ANY(v_sessions)
           AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.session_id = x.session_id)
        RETURNING x.agency_id
      ) SELECT d.agency_id, 'sessions'::varchar, count(*) FROM d GROUP BY d.agency_id;

    RETURN QUERY
      WITH d AS (
        DELETE FROM erasure_requests x WHERE x.erased_at < p_now - interval '24 months' RETURNING x.agency_id
      ) SELECT d.agency_id, 'erasure_requests'::varchar, count(*) FROM d GROUP BY d.agency_id;

    RETURN QUERY
      WITH d AS (DELETE FROM erasure_restore_codes x WHERE x.expires_at < p_now RETURNING 1)
      SELECT NULL::uuid, 'erasure_restore_codes'::varchar, count(*) FROM d HAVING count(*) > 0;

    RETURN QUERY
      WITH d AS (DELETE FROM rate_limits x WHERE x.window_start < p_now - interval '1 day' RETURNING 1)
      SELECT NULL::uuid, 'rate_limits'::varchar, count(*) FROM d HAVING count(*) > 0;

    PERFORM set_config('stickhire.audit_maintenance', 'on', true);
    RETURN QUERY
      WITH d AS (
        DELETE FROM audit_log x WHERE x.occurred_at < p_now - interval '24 months' RETURNING x.agency_id
      ) SELECT d.agency_id, 'audit'::varchar, count(*) FROM d GROUP BY d.agency_id;
    PERFORM set_config('stickhire.audit_maintenance', 'off', true);
  END $$;
--> statement-breakpoint
