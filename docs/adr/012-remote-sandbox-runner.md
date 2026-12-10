# ADR 012: The remote sandbox runner

- Status: Accepted for the code. The deployment settings it refers to (ADR 011) remain a draft for review by a data protection specialist.
- Date: 2026-12-10
- Decided by: Maritha Miracle, CTO

## Context

ADR 011 requires candidate code to run on a separate sandbox host with:

- no database credentials
- no secrets in its environment
- no outbound network
- CPU, memory and time limits

Until now, the worker ran Docker on its own machine, next to the database credentials. ADR 011 blocked production until this changed.

The two machines need answers to three questions:

1. How does the sandbox host know a request comes from the worker, without holding a secret?
2. How is candidate code protected on the way, and how does the worker know a result really came from the sandbox host?
3. What happens when the sandbox host is down or busy?

## Decision

### The sandbox host

`pnpm sandbox:serve` (`src/sandbox-host/`) is a small Node HTTP server with no framework. It has two routes:

- `POST /run` runs the code it is sent in the existing Docker sandbox (`runInSandbox`, ADR 005) and returns the result.
- `GET /health` answers `{"ok":true}`.

**It receives code and nothing else.** A request carries:

- the language
- the solution
- the tests
- whether they are the hidden tests

It never receives a run, session, agency or candidate ID. Any extra field is refused, and so is a body over 1 MB.

**It logs** the language, whether the tests were hidden, the status and the duration. It never logs code or output.

**It refuses to start if:**

- any of these is in its environment: `DATABASE_URL`, `DATABASE_OWNER_URL`, `AUTH_SECRET`, `POOLING_KEY`, `EMAIL_SERVER` or the worker's signing key
- on a deployed host (`DEPLOY_ENV` set):
  - gVisor (`runsc`) is missing
  - its TLS files are not set
  - a pinned sandbox image is not already on the machine. It has no network to pull one, so images are loaded at deploy time.

**It runs at most `SANDBOX_CONCURRENCY` runs at once** (default 2). Beyond that it answers 503.

### Requests are signed; the host holds only the public key

- The worker signs each request with an **Ed25519 private key** (`SANDBOX_SIGNING_KEY`, a secret kept only in the worker's secret store).
- The sandbox host holds only the matching **public key** (`SANDBOX_VERIFY_KEY`), which is not a secret.
- Taking over the sandbox host gives an attacker nothing that can sign a request.

**What is signed** (`src/lib/sandbox/remote-protocol.ts`):

- a version label
- the method and path
- a timestamp
- a random nonce
- the SHA-256 of the body

**What the host refuses:**

- a request more than 60 seconds from its clock
- a nonce it has already seen in the last 2 minutes

So a captured request can't be replayed or altered. Nonces are remembered only after the signature checks out, so unsigned traffic can't fill the list.

The network check stays as well: the sandbox host's security group accepts connections only from the worker's (ADR 011).

`pnpm sandbox:keys` prints a new key pair. Nothing is written to disk.

### TLS, with the key as a file

The sandbox host serves HTTPS (TLS 1.2 or later) with a certificate from a **private certificate authority**. The worker checks the certificate against that CA (`SANDBOX_CA_FILE`). This means:

- candidate code is encrypted on the way
- nothing else on the network can pose as the sandbox host and send back fake results

**The TLS private key is the one documented exception to "no secrets on the sandbox host".**

- It is a file owned by root, readable only by the server process, and named by `SANDBOX_TLS_KEY_FILE`. It is never in the environment, and containers can't see it.
- It unlocks only one thing: posing as the sandbox host. It gives no access to the database, other secrets or candidate data at rest.
- If the host is taken over, revoke the certificate and issue a new one.

Locally and in tests the host may run on plain HTTP. A deployed worker refuses `http://`, and a deployed host refuses to start without TLS.

### When the host can't take a run

If the worker could not connect, the certificate failed, the host was busy (503) or it refused the signature (401), then **the code never ran**. In that case:

- The worker puts the run back in the queue with `release_code_run()` (`drizzle/0016`): status queued, the claim cleared, and **the attempt given back**.
- The worker logs `sandbox.unavailable` and waits 5 seconds before claiming again.
- **An outage never uses up a submission run's three attempts.** It never shows a candidate an error for code that did not run; their run waits in the queue.
- Only the claim holding the run can release it, with the same attempt guard as the result update.

**Other failures are treated as real failures:**

- a reset after connecting, because the code may have run
- no answer within 60 seconds
- an invalid result

They are recorded as an error, as before. A result is accepted only if it matches the expected shape.

### Worker settings

- With `SANDBOX_URL` set, the worker sends runs to the sandbox host and does not need Docker.
- Without it, the worker runs Docker itself, as before. This is for local development only.
- **A deployed worker refuses to start without `SANDBOX_URL` (https), `SANDBOX_CA_FILE` and a valid signing key.** It holds the database credentials, so it must never run candidate code itself.
- The gVisor check moved from the worker to the sandbox host, where the code now runs.

### Tests

**Integration tests** (`tests/integration/remote-sandbox.test.ts`) cover:

- a signed run, where the host receives only the four code fields
- a key the host doesn't know
- a changed body
- an old request
- a replayed request
- no signature
- an oversized body
- an invalid run, and an extra ID field
- the busy answer
- a host that is down
- TLS with a throwaway private CA, trusted and untrusted
- a real Docker run through the host
- the worker giving a run back to the queue during an outage, then finishing it once the host is back, with one score stored

**Unit tests** cover the start-up rules for both sides.

**The end-to-end suite now sends every test run through the sandbox host.**

- Playwright starts it as its own process, with a key pair made for that run and with the app's secrets cleared from its environment.
- The worker gets only the sandbox host's address and the signing key.
- CI therefore proves the whole path on every push.

## Options rejected

1. **A shared HMAC secret.** It is simpler, but the sandbox host would hold a secret, which breaks ADR 011.
2. **The firewall only.** Anything else that got inside the network could send runs.
3. **Plain HTTP relying on AWS network encryption.** There would be no key on the host at all, but the worker could not prove that a result came from the sandbox host.
4. **A queue between the two machines** (for example SQS). The sandbox host would need outbound network access and AWS credentials.
5. **A framework for the server.** There are two routes; `node:http` is enough and adds no dependencies.

## Not done

- **No cloud resources exist.** That includes the sandbox host machine, its security groups, the private CA and the certificates.
- **Certificate issuing and rotation** are manual (runbook) until the private CA is chosen: AWS Private CA, or a small offline CA.
- **Alerts** were added afterwards in [ADR 013](013-sandbox-outage-alerts.md): an email when the host is down for 2 minutes or a run has waited more than 5.
- **The nonce list is in memory.** If the host restarts within the 60-second window, a captured request could be replayed once. It would only re-run code the worker already sent. Accepted.
