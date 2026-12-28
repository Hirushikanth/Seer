# Availability and Database Runbook

**Scope:** 5xx/latency incidents and database connection saturation.

**Normative sources:** `docs/planning/03-System-Architecture.md` §9.2 (connections/timeouts), §9.4 (5xx/latency alert), §9.5–§9.6; ADR-014, ADR-017; PRD §14 (availability 99 % after warm-up; p95 page load < 2 s after warm-up; cold starts accepted).

**Cold starts are expected, not an incident:** under ADR-017 the free web tier sleeps and the first requests after idle may be slow. The 5xx/latency alert is evaluated **after warm-up** and must not page on a cold start that recovers within the client timeout/retry (generous client timeouts, same-key retries). Sustained latency after warm-up is an incident.

## 1. Detection today (monitoring delivery deferred to hosting)

- **Provider HTTP/log dashboards** (Render/Neon once hosted): request count, 5xx share, p95 latency by route pattern; Render cron logs for worker behaviour. Logs contain only request ID, route pattern, status, latency, job name/count/outcome — no ledger content, usernames, raw IPs, tokens or bodies.
- **API logs** locally/at hosting: status counts and latency by route; `X-Request-Id` for correlating a reported failure.
- **Database probes** (break-glass read-only; no query text or content selected):

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

-- Connections by role and state (pool budgets: app_user 10, app_auth 4, worker 2)
SELECT usename, state, count(*) AS sessions,
       max(now() - state_change) AS longest_in_state
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY usename, state
ORDER BY sessions DESC;

-- Current limits
SELECT current_setting('max_connections') AS max_connections,
       (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS current_connections;

-- Lock waits and long transactions (no SQL text, no parameters)
SELECT pid, usename, application_name, state, wait_event_type, wait_event,
       now() - xact_start AS xact_age, now() - state_change AS state_age
FROM pg_stat_activity
WHERE datname = current_database()
  AND (wait_event_type = 'Lock' OR (xact_start IS NOT NULL AND now() - xact_start > interval '30 seconds'))
ORDER BY xact_age DESC NULLS LAST
LIMIT 20;

-- Blocking pairs
SELECT pid, pg_blocking_pids(pid) AS blocked_by
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0;
COMMIT;
```

## 2. Alert: 5xx or latency

**Trigger (arch §9.4, normative):** 5xx responses exceed **1 % of requests for 5 minutes**, or **p95 latency exceeds 2 seconds** after warm-up (p95 page load target < 2 s after warm-up; API latency by route pattern). Cold-start windows are excluded.

**First response:**
1. **Is it a cold start?** Check when the last request activity was and whether latency is recovering. If the instance woke from idle and the spike ends within the cold-start window, record it as expected and close.
2. **Inspect the last deploy.** If the spike started at or within minutes of a deploy (or a config/secret rotation), compare with the previous version and **roll back the last app deploy if correlated** (redeploy previous image; no schema change is implied — rarely, a migration needs its own recovery decision).
3. **Check database saturation** — run [availability.md](availability.md) §3 checks; pool exhaustion, lock waits or a saturated database surfaces as 5xx/latency.
4. **Check the worker:** two consecutive job failures or a stuck erasure job can hold connections or slow the database; see [worker-jobs.md](worker-jobs.md) and [erasure.md](erasure.md).
5. **Check provider status/region:** hosting provider incident, cold-start storms, or rate-limit/edge issues. If outside the agreed region or terms changed, escalate (ADR-015/017) — do not move regions ad hoc.
6. **Check error rate by route pattern** to localise the failing module (auth, ledger posting, reports, export). Auth 5xx may be Argon2 resource limits — check the hash concurrency cap and 429 behaviour (§7.1: 2 concurrent hashes per instance, 100 ms permit wait → 429 `Retry-After: 1`), and the auth 429 runbook ([auth-security.md](auth-security.md) §2).

**Escalation:** controller ("page" in arch §9.4; SEV1 if sustained beyond 15 minutes or data-affecting, else SEV2); provider support if the platform is failing; if data exposure or loss is possible, open [breach-notification.md](breach-notification.md).

**Resolution/verification:** 5xx below 1 % and p95 within target for at least 15 minutes after warm-up; root cause identified (deploy, DB, provider, cold start); rollback or fix recorded; no data corruption (check a normal post/sign-in path and `job_runs` health).

## 3. Alert: database saturation

**Trigger (derived — the planning docs give no numeric threshold; confirm at hosting):** connection usage reaching **80 %** of the provider's connection limit or all connections in a pool budget (`app_user` 10, `app_auth` 4, worker 2) in use; sustained lock waits (queries waiting on locks for more than a few seconds); long-running transactions or idle-in-transaction sessions; CPU/IO at the plan's ceiling; errors such as `too many connections`, Prisma pool timeout, or lock timeouts in logs.

**First response:**
1. **Identify the role/pool and state** from the §1 queries: `app_user` (API financial routes), `app_auth` (auth/security/rate limits), `lifecycle_worker` (jobs), `eraser` (erase), operator. Distinguish:
   - **Pool exhaustion by query load:** many active API queries during a traffic spike or a slow report/export; check `wait_event_type` and durations. Triage the route pattern, roll back the last deploy if correlated, reduce load.
   - **Idle in transaction:** a session holding a transaction (e.g. a slow provider fetch, a stalled client). Web connections have `idle_in_transaction_session_timeout = 10 s`; the worker pool uses 120 s (see [worker-jobs.md](worker-jobs.md) §6). PostgreSQL terminates these on timeout and the transaction rolls back; wait for the timeout unless the transaction is confirmed wedged.
   - **Lock waits:** find blocking pid pairs; identify whether a job holds a row lock (`FOR UPDATE SKIP LOCKED` workers should not block each other) or a long transaction blocks posts. Do not kill the owner/migration connection; terminate a confirmed wedged worker only as a last resort under break-glass, noting that rollback is safe for idempotent jobs.
2. **Check provider limits and plan:** provider connection limit, compute size/scale-to-zero, storage; confirm no unexpected second worker/instance is running and doubling pools.
3. **Do not** raise pool sizes ad hoc, disable timeouts, or add PgBouncer: architecture §9.2 fixes pool sizes and says a pooler is introduced only when measurements justify it and needs a new test and ADR review.
4. **Reduce pressure:** pause/stop non-essential worker runs (provider cron) if the worker is competing for connections; roll back a correlated deploy; wait for the spike to pass.
5. **If the provider limit itself is too low for the workload,** record measurements and evaluate the compliant paid fallback under ADR-015/017 (region, retention and terms still apply).

**Escalation:** controller (SEV2; SEV1 if user-facing errors persist or data integrity is at risk); provider support; review pool sizes/timeouts as a design change if it recurs.

**Resolution/verification:** connections under 80 % with pools below budget, no lock waits or long transactions, 5xx back to baseline, workers resumed and their runs `SUCCEEDED`, cause recorded and (if needed) an ADR/plan change raised.
