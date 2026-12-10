-- Operations alerts (ADR 013).
--
-- ops_alerts holds alert state only, no agency data, so it has no
-- row-level security. The app role reads and updates it; it never deletes
-- rows (one per alert kind, kept for good).
REVOKE DELETE, TRUNCATE ON ops_alerts FROM stickhire_app;
--> statement-breakpoint
REVOKE UPDATE ON ops_alerts FROM stickhire_app;
--> statement-breakpoint
GRANT UPDATE (firing_since, notified_at) ON ops_alerts TO stickhire_app;
--> statement-breakpoint

-- The run queue across every agency, as counts and an age only. The worker
-- connects as the app role, which row-level security limits to one agency
-- at a time, so the cross-agency view goes through this function.
CREATE FUNCTION run_queue_stats(p_now timestamptz)
  RETURNS TABLE (queued integer, oldest_wait_seconds integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT count(*)::integer,
           coalesce(extract(epoch FROM p_now - min(created_at)), 0)::integer
      FROM code_runs
     WHERE status = 'queued'
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION run_queue_stats(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION run_queue_stats(timestamptz) TO stickhire_app;
