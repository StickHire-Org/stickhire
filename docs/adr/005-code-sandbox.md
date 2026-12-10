# ADR 005: Running candidate code in a server-side container sandbox

- Status: Accepted
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO

## Context

Candidates write code and run tests against it during the assessment. Hard rule 8 says all candidate code is untrusted and runs only in the sandbox, with resource and network limits. The Product Architecture document describes a "sandboxed browser workspace" and a "React front end in a sandboxed iframe with restrictive cross-origin policy". It does not say where the candidate's code is executed. Phase 1 left this to an ADR at the start of Phase 3. ADR 003 also left open how long a started session can be resumed.

## Decision

**Code runs on the server, in a throwaway Docker container per run.** It never runs in the candidate's browser, and never in the web app's process.

Each container (`src/lib/sandbox/runner.ts`):

- has no network (`--network none`)
- has a read-only root file system, with a small `/tmp` in memory
- gets the candidate's files as a read-only mount
- runs as an unprivileged user (uid 65534), with all Linux capabilities dropped and `no-new-privileges`
- is limited to 15 seconds wall clock, 256 MB memory (no swap), 1 CPU, 64 processes and 64 open files
- has its output cut at 64 KB
- is removed after the run, or killed on timeout

These limits are tested against real containers in `tests/integration/sandbox.test.ts`.

**A separate worker process runs the containers.** `pnpm worker` is the only process that talks to Docker. The web app never gets Docker access, so a bug in a web route cannot start a container.

**The code_runs table is the run queue.** A run request inserts a row. The worker claims the oldest queued row with `claim_code_run()`, which uses `FOR UPDATE SKIP LOCKED` so two runners never take the same row. Runs stuck in "running" for over 5 minutes (a crashed worker) are marked as errors. Each row keeps a snapshot of the code it ran. Candidates poll for the result.

**pg-boss is used for scheduled jobs only.** It ends sessions whose time is up (every minute) and deletes data past retention (daily at 03:00 UTC). These are already in PostgreSQL, so no Redis is needed.

**On submission, the hidden tests run the same way.** Candidates never see hidden tests or their results. The recruiter view of those results comes in Phase 4.

**Resume ends at the deadline, plus 30 seconds' grace.** A session's deadline is its start time plus the task's time limit. The grace covers the final autosave and network delay. After that, the session ends as "time expired", either at the candidate's next request or at the worker's next minute sweep. This answers the open question in ADR 003.

**Python and JavaScript first.** Both use the test runner that comes with the language (`unittest` and `node --test`), so the images need nothing installed and nothing is downloaded at run time.

**The AI assistant is a labelled placeholder.** The provider and model are still open in the architecture and compliance documents, and choosing one needs a hosting region, a no-training commitment and a transfer mechanism first. The placeholder returns a fixed reply that says it is not an answer, so the workspace and its capture can be built and tested.

## Options rejected

1. **Run code in the browser (Pyodide, Web Workers, an iframe).** No server cost, but the hidden tests would have to be sent to the browser, where a candidate could read them, and the results could be faked. It also cannot enforce a memory limit reliably.
2. **A hosted code execution service.** Less to run, but candidate work would go to another sub-processor. That would need adding to the compliance framework and the agency contracts before any pilot.
3. **Firecracker microVMs now.** Stronger isolation than containers, but much more to operate for a pre-pilot with synthetic data only.
4. **Run Docker from the web app.** Simpler, but every web route would then sit one bug away from starting containers.

## Not done yet (Phase 7, hardening)

> Update, Phase 7: done or decided in [ADR 011](011-deployment-and-hardening.md). gVisor is required on deployed servers, images are pinned by digest, and runs are capped per agency. The separate sandbox host is specified there, and its remote runner is built ([ADR 012](012-remote-sandbox-runner.md)).

- Run containers under gVisor (`SANDBOX_RUNTIME=runsc`, already supported by the worker) or in a separate host or VM, so a container escape does not reach the database.
- Pin images by digest, not by tag.
- Per-agency and global run rate limits, beyond the current one-at-a-time and 60-runs-per-session limits.

## Differences from the documents

- The documents place the workspace in a "sandboxed iframe". The workspace is a normal page with strict security headers. The iframe's purpose is to keep untrusted code away from the page. That is met here by never running candidate code in the browser at all. If an iframe is still wanted (for example to embed the workspace on an agency's site), it can be added in Phase 7.
