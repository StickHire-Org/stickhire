-- Remote sandbox runner (ADR 012).
--
-- When the sandbox host cannot be reached, is busy or refuses the worker's
-- signature, the run was never executed. The worker hands it back to the
-- queue with release_code_run(): status queued, the claim cleared, and the
-- attempt given back, so an outage never uses up a submission run's three
-- attempts and never shows the candidate an error for code that did not run.
--
-- Only the claim that holds the run may release it (same attempt guard as
-- the result update in src/jobs/handlers.ts). The app role cannot update
-- attempts or claimed_at directly.
CREATE FUNCTION release_code_run(p_run uuid, p_attempt integer)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    UPDATE code_runs
       SET status = 'queued', claimed_at = NULL, attempts = attempts - 1
     WHERE id = p_run AND status = 'running' AND attempts = p_attempt;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION release_code_run(uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION release_code_run(uuid, integer) TO stickhire_app;
