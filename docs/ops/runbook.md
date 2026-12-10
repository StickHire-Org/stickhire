# Operations runbook

> **DRAFT, for review by a data protection specialist.** Nothing here has been carried out in production: no production environment exists yet. The settings it refers to are in [ADR 011](../adr/011-deployment-and-hardening.md).

Owner: Maritha Miracle, CTO.

## 1. Key and secret backups

| Secret | Where it lives | Backup copy |
|---|---|---|
| `AUTH_SECRET` | AWS Secrets Manager, eu-west-2 | **To record before go-live:** the password manager vault entry, kept apart from the AWS account |
| `POOLING_KEY` | AWS Secrets Manager, eu-west-2 | **To record before pooling is switched on in production** (ADR 010) |
| Database owner password | AWS Secrets Manager, eu-west-2 | Not backed up; reset through RDS if lost |
| KMS key for RDS | AWS KMS, eu-west-2 | Managed by AWS; scheduled deletion is blocked by IAM policy |

**Before rotating `AUTH_SECRET`:**

1. Run `pnpm erasure:restore export <file>` (section 3), and keep the file, encrypted, until the old backups expire.
2. Rate-limit counters reset, which is harmless.

Staff sessions are stored in the database, so they survive the rotation.

Erasure restore codes made under the old secret will not match after rotation, which is why step 1 comes first.

## 2. Deploying

1. Merge to `main` only with CI green. CI includes the dependency audit.
2. Run migrations with the owner role: `pnpm db:migrate`. This also creates any new job queues.
3. Deploy the web app and the worker with `DEPLOY_ENV=production`. Each refuses to start if a production setting is unsafe, and the error names the setting.
4. Check `/api/health` returns `{"ok":true}`.

## 3. Restoring a database backup

Backups keep deleted data for up to 35 days. **A restore must re-apply every erasure carried out since the backup was taken.** Skipping step 1 or step 4 brings erased candidate data back.

1. **Before restoring**, export the erasure restore codes from the live database (if it is still reachable):

   ```sh
   pnpm erasure:restore export restore-codes.json
   ```

   - The file holds keyed codes and request dates, never a candidate reference.
   - The file is created readable by its owner only, and the command refuses to overwrite an existing file. Keep it on an encrypted disk, and delete it when the restore is finished.
   - If the live database is lost, take the codes from the most recent backup that has them. Codes are kept for 40 days, longer than any backup.
2. **Restore** the RDS snapshot or point-in-time copy into a **new** instance in eu-west-2. Never overwrite the live instance.
3. Point a maintenance copy of the app at the new instance, with traffic off.
4. **Re-apply erasures:**

   ```sh
   pnpm erasure:restore reapply restore-codes.json
   ```

   - It prints how many candidates were erased again.
   - It is safe to run twice.
   - Each re-erasure writes an `erasure.reapplied` audit entry.
5. Check that the erased count is plausible, then switch traffic to the new instance.
6. Delete `restore-codes.json`. Record the restore, the reason and the count in the incident log.
7. If the restore was for a breach, follow the [breach procedure](breach-procedure.md) as well.

## 4. Content Security Policy rollout

1. Deploy with `CSP_MODE=report-only`. This is the default.
2. Watch the logs for `"event":"csp.violation"`. Each entry has the directive, the blocked origin and the page path, with tokens masked.
3. Fix each cause in the code. Don't loosen the policy unless the fix is impossible; if it is, record why in ADR 011.
4. After **7 days with no violations** from real pages, set `CSP_MODE=enforce` and redeploy.
5. Keep watching for a week. To roll back, set `CSP_MODE=report-only`.

## 5. HSTS ramp

`HSTS_MAX_AGE` is in seconds. Raise it only while nothing is broken over HTTPS.

| Step | Value | Hold for |
|---|---|---|
| 1 | `300` (the default) | 1 day |
| 2 | `86400` | 1 week |
| 3 | `31536000` | permanent |

`includeSubDomains` and `preload` are not sent. Add them only when every subdomain serves HTTPS, and record that in ADR 011. Browsers keep a preload for months.

## 6. Rate limits

- A user locked out of sign-in waits 15 minutes. There is no manual unlock by design.
- If a legitimate office shares one IP and hits the per-IP limits, raise the limit in `src/lib/rate-limit.ts` and deploy. Never set `RATE_LIMIT_RELAXED` on a deployed server; it refuses to start.
- Counters are deleted daily by the retention job.

## 7. Sandbox

Candidate code runs only on the sandbox host (ADR 012). The worker reaches it over HTTPS and signs each request.

**Setting up the sandbox host:**

1. Use its own instance with Docker and gVisor (`runsc`), in a private subnet. Its security group allows inbound connections only from the worker's security group, and no egress except its log endpoint.
2. Load the pinned images at deploy time: `pnpm sandbox:pull` while the image is built, never at run time. The host refuses to start if one is missing.
3. Issue its certificate from the private CA, with the host's internal DNS name as the subject alternative name.
   - Install the certificate and key as root-owned files, the key readable only by the server process.
   - Set `SANDBOX_TLS_CERT_FILE` and `SANDBOX_TLS_KEY_FILE` to their paths.
4. Set `SANDBOX_VERIFY_KEY` (public) and `SANDBOX_RUNTIME=runsc`. Set nothing else secret: the host refuses to start with any of the app's secrets in its environment.
5. Start it with `pnpm sandbox:serve` and check that `GET /health` answers `{"ok":true}` from the worker's network.

**On the worker:**

- Set `SANDBOX_URL` (https, the host's internal name), `SANDBOX_CA_FILE` (the private CA's certificate) and `SANDBOX_SIGNING_KEY`. The signing key comes from Secrets Manager.
- The worker refuses to start on a deployed server without them.

**Keys and certificates:**

- **New key pair:** run `pnpm sandbox:keys`. Put the signing key in the worker's secret, and the verify key in the sandbox host's settings. Deploy the sandbox host first, then the worker; runs queued in between wait.
- **Certificate renewal:** issue a new certificate before the old one expires. Replace the files and restart the sandbox host.
- **If the sandbox host is compromised:** stop it, revoke its certificate, and rebuild it from the image. It holds no secret that unlocks anything else; the signing key stays on the worker.
- **If the worker is compromised:** rotate the key pair as well as the worker's other secrets.

**Alerts (ADR 013).** `OPS_ALERT_EMAIL` gets an email when:

- the sandbox host has not answered its health check for 2 minutes
- a run has waited in the queue more than 5 minutes

There is a reminder every hour while an alert lasts, and an email when it clears. A deployed worker refuses to start without the address.

**At deployment,** create a CloudWatch metric filter on `"event":"sandbox_watch.checked"` in the worker's log group, and an alarm:

- missing for 5 minutes
- missing data treated as breaching
- notifies an SNS topic that emails the same address

This catches a dead worker, which can't send its own alert.

**When the sandbox host is down:**

- The worker logs `sandbox.unavailable` every 5 seconds per runner.
- Runs go back to the queue without using an attempt; candidates see their run as queued.
- Nothing is lost. When the host is back, the queue drains.
- `signature refused` in the log means the key pair doesn't match. The host is healthy, so this shows up as the "stuck in the queue" alert, not "not answering".

**Other points:**

- The sandbox host refuses to start on a deployed server without gVisor (`SANDBOX_RUNTIME=runsc` and the runtime installed in Docker), and without its TLS files.
- To update a sandbox image:
  1. Change the digest in `src/lib/sandbox/languages.ts`.
  2. Run `pnpm sandbox:pull` and the sandbox integration tests.
  3. Rebuild the sandbox host's image with the new images, and deploy it.
- Stuck submission runs are requeued automatically, up to 3 attempts. Missed scores are recovered every 5 minutes. Neither needs manual action.

## 8. Load test (staging only)

```sh
LOAD_BASE_URL=https://staging.example LOAD_SESSIONS=50 LOAD_CONCURRENCY=10 pnpm load:test
```

- Staging must run with synthetic data only, and with `RATE_LIMIT_RELAXED=true` for the duration. Staging is the only deployed environment where that is acceptable; remove it afterwards.
- The script refuses `DEPLOY_ENV=production`.
- Supply prices as environment variables (see the script's header) to get a cost per session.

## 9. Incident log

Every incident, restore and breach-procedure activation gets an entry. Record:

- date
- what happened
- data affected (categories and counts, never names)
- who was told and when
- what was changed

Location: **to decide before go-live**. It must be outside the production AWS account.
