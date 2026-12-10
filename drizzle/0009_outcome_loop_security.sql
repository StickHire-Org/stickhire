-- Security rules and functions for the Phase 5 outcome loop. Hand-written.

-- ---------------------------------------------------------------------------
-- Agency isolation (placement_outcomes already has it, from 0001)
-- ---------------------------------------------------------------------------
ALTER TABLE placements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON placements
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint
ALTER TABLE outcome_prompts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON outcome_prompts
  USING (agency_id = current_agency_id()) WITH CHECK (agency_id = current_agency_id());
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- What the app may change
-- ---------------------------------------------------------------------------

-- A placement's dates and window are fixed once recorded. Outcomes are a
-- history: a correction adds a row. Sent prompts are a record of what was
-- sent. The app adds to all three and never edits or deletes.
REVOKE UPDATE, DELETE, TRUNCATE ON placements FROM stickhire_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON placement_outcomes FROM stickhire_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON outcome_prompts FROM stickhire_app;
--> statement-breakpoint
GRANT UPDATE (rebate_window_days, day30_prompts) ON agencies TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The outcome email link
-- ---------------------------------------------------------------------------

-- Like find_assessment_link(): the agency is unknown until the token is
-- found, so this runs with the owner's rights and returns only the
-- prompt's id and agency to a caller who already holds the token. The app
-- then continues under the agency's row-level security.
CREATE FUNCTION find_outcome_prompt(p_token_hash bytea)
  RETURNS TABLE (prompt_id uuid, agency_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT id, agency_id FROM outcome_prompts WHERE token_hash = p_token_hash $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION find_outcome_prompt(bytea) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION find_outcome_prompt(bytea) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Which outcome emails are due (run daily by the worker, any agency)
-- ---------------------------------------------------------------------------

-- p_today is today's date in London. A checkpoint is due from its date
-- (start + 30 days for DAY30, start + the window for WINDOW_END) until an
-- outcome is recorded for it. No more questions are asked once the latest
-- outcome at any checkpoint is LEFT or REBATE (the placement has ended),
-- and DAY30 is not asked once WINDOW_END has an answer. Each checkpoint
-- gets a first email and, if still unanswered 7 days later, one reminder.
CREATE FUNCTION due_outcome_prompts(p_today date)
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
      SELECT p.id, p.agency_id, 'DAY30'::varchar AS checkpoint, p.start_date + 30 AS due
        FROM placements p
       WHERE p.day30_prompt AND p.rebate_window_days > 30
      UNION ALL
      SELECT p.id, p.agency_id, 'WINDOW_END'::varchar, p.window_end_date FROM placements p
    ),
    open AS (
      SELECT c.id, c.agency_id, c.checkpoint
        FROM checkpoints c
       WHERE c.due <= p_today
         AND c.id NOT IN (SELECT e.placement_id FROM ended e)
         AND NOT EXISTS (SELECT 1 FROM latest l WHERE l.placement_id = c.id AND l.checkpoint = c.checkpoint)
         AND NOT (c.checkpoint = 'DAY30'
                  AND EXISTS (SELECT 1 FROM latest l WHERE l.placement_id = c.id AND l.checkpoint = 'WINDOW_END'))
    )
    SELECT o.id, o.agency_id, o.checkpoint, 'first'::varchar
      FROM open o
     WHERE NOT EXISTS (SELECT 1 FROM outcome_prompts q WHERE q.placement_id = o.id AND q.checkpoint = o.checkpoint)
    UNION ALL
    SELECT o.id, o.agency_id, o.checkpoint, 'reminder'::varchar
      FROM open o
      JOIN outcome_prompts f ON f.placement_id = o.id AND f.checkpoint = o.checkpoint AND f.kind = 'first'
     WHERE (f.sent_at AT TIME ZONE 'Europe/London')::date + 7 <= p_today
       AND NOT EXISTS (
         SELECT 1 FROM outcome_prompts r WHERE r.placement_id = o.id AND r.checkpoint = o.checkpoint AND r.kind = 'reminder')
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION due_outcome_prompts(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION due_outcome_prompts(date) TO stickhire_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- "Reports given", per agency, for StickHire staff
-- ---------------------------------------------------------------------------

-- Counts only: for each agency, how many outcome checkpoints it was asked
-- about by email, and how many of those have an answer. No candidate,
-- placement or user data leaves the function.
CREATE FUNCTION outcome_reports_given()
  RETURNS TABLE (agency_id uuid, agency_name varchar, requested bigint, given bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.id, a.name,
           count(q.placement_id),
           count(q.placement_id) FILTER (WHERE EXISTS (
             SELECT 1 FROM placement_outcomes o WHERE o.placement_id = q.placement_id AND o.checkpoint = q.checkpoint))
      FROM agencies a
      LEFT JOIN outcome_prompts q ON q.agency_id = a.id AND q.kind = 'first'
     GROUP BY a.id, a.name
     ORDER BY a.name
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION outcome_reports_given() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION outcome_reports_given() TO stickhire_app;
