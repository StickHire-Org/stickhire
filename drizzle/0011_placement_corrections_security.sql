-- Start-date corrections, and the 12-month deletion of placements and
-- outcomes. Hand-written.

ALTER TABLE placement_corrections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON placement_corrections
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
-- A correction is a record: the app adds them and never edits or deletes.
REVOKE UPDATE, DELETE, TRUNCATE ON placement_corrections FROM stickhire_app;
--> statement-breakpoint

-- The dates in use for each placement: the latest correction, or the
-- dates recorded with the placement. security_invoker makes the view
-- apply the caller's row-level security, so an agency sees only its own.
CREATE VIEW placement_dates WITH (security_invoker = true) AS
  SELECT p.id AS placement_id, p.agency_id,
         coalesce(c.start_date, p.start_date) AS start_date,
         coalesce(c.window_end_date, p.window_end_date) AS window_end_date
    FROM placements p
    LEFT JOIN LATERAL (
      SELECT x.start_date, x.window_end_date FROM placement_corrections x
       WHERE x.placement_id = p.id
       ORDER BY x.created_at DESC, x.id DESC
       LIMIT 1
    ) c ON true;
--> statement-breakpoint
GRANT SELECT ON placement_dates TO stickhire_app;
--> statement-breakpoint

-- As in 0009, but with corrected dates, and an email is matched to its
-- checkpoint's date: if a start date is corrected, the checkpoint is
-- asked about again on its new date.
CREATE OR REPLACE FUNCTION due_outcome_prompts(p_today date)
  RETURNS TABLE (placement_id uuid, agency_id uuid, checkpoint varchar, kind varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH latest AS (
      SELECT DISTINCT ON (o.placement_id, o.checkpoint) o.placement_id, o.checkpoint, o.result
        FROM placement_outcomes o
       ORDER BY o.placement_id, o.checkpoint, o.reported_at DESC, o.outcome_id DESC
    ),
    ended AS (SELECT DISTINCT l.placement_id FROM latest l WHERE l.result <> 'STAYED'),
    checkpoints AS (
      SELECT p.id, p.agency_id, 'DAY30'::varchar AS checkpoint, d.start_date + 30 AS due
        FROM placements p JOIN placement_dates d ON d.placement_id = p.id
       WHERE p.day30_prompt AND p.rebate_window_days > 30
      UNION ALL
      SELECT p.id, p.agency_id, 'WINDOW_END'::varchar, d.window_end_date
        FROM placements p JOIN placement_dates d ON d.placement_id = p.id
    ),
    open AS (
      SELECT c.id, c.agency_id, c.checkpoint, c.due
        FROM checkpoints c
       WHERE c.due <= p_today
         AND c.id NOT IN (SELECT e.placement_id FROM ended e)
         AND NOT EXISTS (SELECT 1 FROM latest l WHERE l.placement_id = c.id AND l.checkpoint = c.checkpoint)
         AND NOT (c.checkpoint = 'DAY30'
                  AND EXISTS (SELECT 1 FROM latest l WHERE l.placement_id = c.id AND l.checkpoint = 'WINDOW_END'))
    )
    SELECT o.id, o.agency_id, o.checkpoint, 'first'::varchar
      FROM open o
     WHERE NOT EXISTS (
       SELECT 1 FROM outcome_prompts q WHERE q.placement_id = o.id AND q.checkpoint = o.checkpoint AND q.due_date = o.due)
    UNION ALL
    SELECT o.id, o.agency_id, o.checkpoint, 'reminder'::varchar
      FROM open o
      JOIN outcome_prompts f
        ON f.placement_id = o.id AND f.checkpoint = o.checkpoint AND f.kind = 'first' AND f.due_date = o.due
     WHERE (f.sent_at AT TIME ZONE 'Europe/London')::date + 7 <= p_today
       AND NOT EXISTS (
         SELECT 1 FROM outcome_prompts r
          WHERE r.placement_id = o.id AND r.checkpoint = o.checkpoint AND r.kind = 'reminder' AND r.due_date = o.due)
  $$;
--> statement-breakpoint

-- Retention, as in 0005, plus: a placement, its outcomes, its sent
-- emails and its corrections are deleted 12 months after its rebate
-- window ends (in London). The return type changes, so the function is
-- dropped and created again.
DROP FUNCTION purge_expired_data(timestamptz);
--> statement-breakpoint
CREATE FUNCTION purge_expired_data(p_now timestamptz)
  RETURNS TABLE (agency_id uuid, telemetry_deleted bigint, work_deleted bigint, placements_deleted bigint)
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
    pl AS (
      DELETE FROM placements x USING placement_dates d
       WHERE d.placement_id = x.id
         AND d.window_end_date + interval '12 months' < (p_now AT TIME ZONE 'Europe/London')::date
      RETURNING x.agency_id
    ),
    tc AS (SELECT t.agency_id, count(*) AS n FROM t GROUP BY t.agency_id),
    wc AS (
      SELECT w.agency_id, count(*) AS n
        FROM (SELECT agency_id FROM w1 UNION ALL SELECT agency_id FROM w2 UNION ALL SELECT agency_id FROM w3) w
       GROUP BY w.agency_id
    ),
    pc AS (SELECT pl.agency_id, count(*) AS n FROM pl GROUP BY pl.agency_id),
    agencies_hit AS (SELECT agency_id FROM tc UNION SELECT agency_id FROM wc UNION SELECT agency_id FROM pc)
    SELECT h.agency_id, coalesce(tc.n, 0), coalesce(wc.n, 0), coalesce(pc.n, 0)
      FROM agencies_hit h
      LEFT JOIN tc ON tc.agency_id = h.agency_id
      LEFT JOIN wc ON wc.agency_id = h.agency_id
      LEFT JOIN pc ON pc.agency_id = h.agency_id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_expired_data(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_expired_data(timestamptz) TO stickhire_app;
