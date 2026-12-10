-- Phase 6 (ADR 010): pooled calibration records, erasure and retention.
-- Hand-written.

-- ---------------------------------------------------------------------------
-- Pooling settings: one place for every threshold. Append-only, so the
-- table itself is the record of every change. Not agency data, so no
-- row-level security; changing it is a staff-only action in the app.
-- ---------------------------------------------------------------------------
REVOKE UPDATE, DELETE, TRUNCATE ON pooling_settings FROM stickhire_app;
--> statement-breakpoint
INSERT INTO pooling_settings
  (min_agencies, min_placements, min_per_band, min_reports_given_percent, max_agency_share_percent, copy_after_days, reason)
  VALUES (5, 30, 5, 70, 40, 30, 'Initial values approved for Phase 6.');
--> statement-breakpoint

-- Agency admins set how long assessments are kept (the app may update
-- only the agency's own settings columns; see 0003 and 0009).
GRANT UPDATE (assessment_retention_months) ON agencies TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Pooled records: the app may add rows and nothing else. It cannot read
-- them; pooled_report() below is the only way out, and it returns counts
-- per band only when every threshold is met.
-- ---------------------------------------------------------------------------
REVOKE ALL ON calibration_records FROM stickhire_app;
--> statement-breakpoint
GRANT INSERT ON calibration_records TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Erasure requests: per agency, and never edited or deleted by the app.
-- ---------------------------------------------------------------------------
ALTER TABLE erasure_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON erasure_requests
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON erasure_requests FROM stickhire_app;
--> statement-breakpoint

-- A placement's final outcome: the first checkpoint where the person had
-- left, or else the window-end answer. The latest answer for that
-- checkpoint counts (corrections), and first_reported is when that
-- checkpoint was first answered. Used by the definer functions only.
CREATE VIEW placement_final_outcomes AS
  WITH latest AS (
    SELECT DISTINCT ON (o.placement_id, o.checkpoint) o.placement_id, o.checkpoint, o.result, o.reason_category
      FROM placement_outcomes o
     ORDER BY o.placement_id, o.checkpoint, o.reported_at DESC, o.outcome_id DESC
  ),
  firsts AS (
    SELECT o.placement_id, o.checkpoint, min(o.reported_at) AS first_reported
      FROM placement_outcomes o GROUP BY o.placement_id, o.checkpoint
  )
  SELECT DISTINCT ON (l.placement_id) l.placement_id, l.result, l.reason_category, f.first_reported
    FROM latest l JOIN firsts f ON f.placement_id = l.placement_id AND f.checkpoint = l.checkpoint
   WHERE l.checkpoint = 'WINDOW_END' OR l.result <> 'STAYED'
   ORDER BY l.placement_id, CASE WHEN l.checkpoint = 'DAY30' THEN 0 ELSE 1 END;
--> statement-breakpoint
REVOKE ALL ON placement_final_outcomes FROM stickhire_app;
--> statement-breakpoint

-- An erasure request locks the candidate's placements while it is being
-- added. A copy run holds the same locks from claim to commit, so the two
-- cannot interleave: whichever starts first finishes first, and
-- mark_placements_copied() refuses a batch if a request got in first.
CREATE FUNCTION erasure_request_lock_placements() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM placements p
      JOIN assessment_sessions s ON s.session_id = p.session_id
     WHERE s.agency_id = NEW.agency_id AND s.candidate_ref = NEW.candidate_ref
       FOR UPDATE OF p;
    RETURN NEW;
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION erasure_request_lock_placements() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER erasure_requests_lock_placements
  BEFORE INSERT ON erasure_requests
  FOR EACH ROW EXECUTE FUNCTION erasure_request_lock_placements();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Copying placements into the pool (src/lib/pooling/copy.ts)
-- ---------------------------------------------------------------------------

-- The placements due to be copied, locked until the copy run commits:
-- not yet copied, final outcome first recorded at least copy_after_days
-- ago (London dates), and no erasure request pending for the candidate.
CREATE FUNCTION claim_calibration_copies(p_today date)
  RETURNS TABLE (placement_id uuid, agency_id uuid, session_id uuid, result varchar, reason_category varchar)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT p.id, p.agency_id, p.session_id, f.result, f.reason_category
      FROM placements p
      JOIN placement_final_outcomes f ON f.placement_id = p.id
     WHERE NOT p.copied
       AND (f.first_reported AT TIME ZONE 'Europe/London')::date
           + (SELECT s.copy_after_days FROM pooling_settings s ORDER BY s.id DESC LIMIT 1) <= p_today
       AND NOT EXISTS (
         SELECT 1 FROM erasure_requests r
           JOIN assessment_sessions s ON s.agency_id = r.agency_id AND s.candidate_ref = r.candidate_ref
          WHERE s.session_id = p.session_id AND r.erased_at IS NULL)
       FOR UPDATE OF p
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION claim_calibration_copies(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION claim_calibration_copies(date) TO stickhire_app;
--> statement-breakpoint

-- Marks a batch as copied, in the same transaction as the insert. Checks
-- again, with a fresh view of the data, that no erasure request arrived
-- for any of them; if one did, the whole batch is rolled back.
CREATE FUNCTION mark_placements_copied(p_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE n integer;
  BEGIN
    IF EXISTS (
      SELECT 1 FROM placements p
        JOIN assessment_sessions s ON s.session_id = p.session_id
        JOIN erasure_requests r ON r.agency_id = s.agency_id AND r.candidate_ref = s.candidate_ref
       WHERE p.id = ANY(p_ids) AND r.erased_at IS NULL
    ) THEN
      RAISE EXCEPTION 'erasure_pending: an erasure request arrived for a placement in this batch';
    END IF;
    UPDATE placements SET copied = true WHERE id = ANY(p_ids) AND NOT copied;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> cardinality(p_ids) THEN
      RAISE EXCEPTION 'copy_mismatch: % of % placements could be marked', n, cardinality(p_ids);
    END IF;
    RETURN n;
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION mark_placements_copied(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION mark_placements_copied(uuid[]) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The pooled report: the only way to read the pool.
--
-- p_codes are the keyed codes of the agencies whose "reports given" meets
-- the threshold. The app works them out, because only the app holds the
-- key. Returns no rows at all unless the pool has min_agencies agencies
-- and min_placements placements. A band below min_per_band, or where one
-- agency holds more than max_agency_share_percent, is returned as
-- too_few with every count null.
-- ---------------------------------------------------------------------------
CREATE FUNCTION pooled_report(p_codes text[])
  RETURNS TABLE (dimension varchar, band varchar, too_few boolean, placements bigint, stayed bigint, left_for_other_offer bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH s AS (SELECT * FROM pooling_settings ORDER BY id DESC LIMIT 1),
    pool AS (SELECT * FROM calibration_records c WHERE c.agency_code = ANY(p_codes)),
    big_enough AS (
      SELECT 1 FROM pool, s
       GROUP BY s.min_agencies, s.min_placements
      HAVING count(DISTINCT pool.agency_code) >= s.min_agencies AND count(*) >= s.min_placements
    ),
    long AS (
      SELECT 'work'::varchar AS dimension, work_band AS band, agency_code, outcome, reason_category FROM pool
      UNION ALL
      SELECT 'ai'::varchar, ai_band, agency_code, outcome, reason_category FROM pool
    ),
    bands AS (
      SELECT l.dimension, l.band, count(*) AS n,
             count(*) FILTER (WHERE l.outcome = 'STAYED') AS stayed,
             count(*) FILTER (WHERE l.reason_category = 'left_for_other_offer') AS other_offer
        FROM long l GROUP BY l.dimension, l.band
    ),
    top_share AS (
      SELECT x.dimension, x.band, max(x.n) AS top
        FROM (SELECT l.dimension, l.band, l.agency_code, count(*) AS n FROM long l GROUP BY 1, 2, 3) x
       GROUP BY x.dimension, x.band
    ),
    judged AS (
      SELECT b.*, (b.n < s.min_per_band OR t.top * 100 > s.max_agency_share_percent * b.n) AS too_few
        FROM bands b JOIN top_share t ON t.dimension = b.dimension AND t.band = b.band, s
    )
    SELECT j.dimension, j.band, j.too_few,
           CASE WHEN j.too_few THEN NULL ELSE j.n END,
           CASE WHEN j.too_few THEN NULL ELSE j.stayed END,
           CASE WHEN j.too_few THEN NULL ELSE j.other_offer END
      FROM judged j
     WHERE EXISTS (SELECT 1 FROM big_enough)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pooled_report(text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pooled_report(text[]) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The audit log stays append-only for the app (no UPDATE or DELETE
-- privilege). For the owner, the trigger now allows two maintenance
-- jobs that switch it on for their own transaction: the 24-month
-- retention delete and erasure (which unlinks entries from the erased
-- person). Setting the switch gives the app nothing: it still has no
-- privilege to change the table.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit_log_block_changes() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF current_setting('stickhire.audit_maintenance', true) = 'on' THEN
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'audit_log is append-only';
  END $$;
--> statement-breakpoint

-- Audit entries no longer copy rubric marks or flag decisions (they
-- outlive the session they describe). Remove the copies already made.
SET stickhire.audit_maintenance = 'on';
--> statement-breakpoint
UPDATE audit_log SET metadata = metadata - 'mark' WHERE action = 'rubric.marked' AND metadata ? 'mark';
--> statement-breakpoint
UPDATE audit_log SET metadata = metadata - 'decision' WHERE action = 'flag.reviewed' AND metadata ? 'decision';
--> statement-breakpoint
RESET stickhire.audit_maintenance;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Erasure (src/lib/erasure.ts): carries out every pending request.
--
-- For the candidate reference: deletes its placements (with corrections,
-- outcome emails and outcomes), its links, and its sessions (with
-- telemetry, work, assistant messages, code runs, features, flags, flag
-- reviews and marks). Audit entries that pointed at any of those now
-- point at the erasure request instead. The request keeps only its ID,
-- dates and result. Pooled copies already made cannot be found, so they
-- stay; pooled_copy_made says whether there was one.
-- ---------------------------------------------------------------------------
CREATE FUNCTION process_erasure_requests(p_now timestamptz)
  RETURNS TABLE (request_id uuid, agency_id uuid, result varchar, counts jsonb, pooled_copy_made boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    v_sessions uuid[];
    v_links uuid[];
    v_placements uuid[];
    v_flags uuid[];
    v_copied boolean;
    v_counts jsonb;
    v_unlinked bigint;
    v_result varchar;
  BEGIN
    FOR r IN
      SELECT e.id, e.agency_id, e.candidate_ref FROM erasure_requests e
       WHERE e.erased_at IS NULL ORDER BY e.requested_at FOR UPDATE SKIP LOCKED
    LOOP
      SELECT coalesce(array_agg(s.session_id), '{}') INTO v_sessions
        FROM assessment_sessions s WHERE s.agency_id = r.agency_id AND s.candidate_ref = r.candidate_ref;
      SELECT coalesce(array_agg(l.id), '{}') INTO v_links
        FROM assessment_links l WHERE l.agency_id = r.agency_id AND l.candidate_ref = r.candidate_ref;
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
      UPDATE audit_log a SET target_type = 'erasure_request', target_id = r.id::text
       WHERE a.agency_id = r.agency_id
         AND ((a.target_type = 'assessment_session' AND a.target_id = ANY(v_sessions::text[]))
           OR (a.target_type = 'assessment_link' AND a.target_id = ANY(v_links::text[]))
           OR (a.target_type = 'placement' AND a.target_id = ANY(v_placements::text[]))
           OR (a.target_type = 'integrity_flag' AND a.target_id = ANY(v_flags::text[])));
      GET DIAGNOSTICS v_unlinked = ROW_COUNT;
      PERFORM set_config('stickhire.audit_maintenance', 'off', true);
      v_counts := v_counts || jsonb_build_object('audit_entries_unlinked', v_unlinked);

      v_result := CASE WHEN cardinality(v_links) + cardinality(v_sessions) = 0 THEN 'nothing_found' ELSE 'erased' END;
      UPDATE erasure_requests e SET candidate_ref = NULL, erased_at = p_now, result = v_result WHERE e.id = r.id;

      request_id := r.id;
      agency_id := r.agency_id;
      result := v_result;
      counts := v_counts;
      pooled_copy_made := v_copied;
      RETURN NEXT;
    END LOOP;
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION process_erasure_requests(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION process_erasure_requests(timestamptz) TO stickhire_app;
--> statement-breakpoint

-- For StickHire staff: every agency's requests, as IDs and dates only.
CREATE FUNCTION erasure_requests_overview()
  RETURNS TABLE (id uuid, requested_at timestamptz, due_by date, erased_at timestamptz, result varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT e.id, e.requested_at, e.due_by, e.erased_at, e.result FROM erasure_requests e ORDER BY e.requested_at DESC
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION erasure_requests_overview() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION erasure_requests_overview() TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Retention, as in 0011, plus:
-- - sessions (with their scores, flags, marks, reviews and links) after
--   the agency's assessment_retention_months, but never while the
--   session still has a placement;
-- - a placement 12 months after its window ends, except that while
--   pooling is on (p_wait_for_copy) one with a final outcome waits until
--   it has been copied;
-- - links never started, 90 days after they expired;
-- - audit entries, and finished erasure requests, after 24 months.
-- One row per agency and kind; the job sums them for the audit log.
-- ---------------------------------------------------------------------------
DROP FUNCTION purge_expired_data(timestamptz);
--> statement-breakpoint
CREATE FUNCTION purge_expired_data(p_now timestamptz, p_wait_for_copy boolean)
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

    PERFORM set_config('stickhire.audit_maintenance', 'on', true);
    RETURN QUERY
      WITH d AS (
        DELETE FROM audit_log x WHERE x.occurred_at < p_now - interval '24 months' RETURNING x.agency_id
      ) SELECT d.agency_id, 'audit'::varchar, count(*) FROM d GROUP BY d.agency_id;
    PERFORM set_config('stickhire.audit_maintenance', 'off', true);
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_expired_data(timestamptz, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_expired_data(timestamptz, boolean) TO stickhire_app;
