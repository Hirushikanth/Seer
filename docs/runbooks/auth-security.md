# Auth, Session and Break-Glass Runbook

**Scope:** Auth failure and 429 spikes, token/session incidents (revocation and secret rotation), and the break-glass operator-access procedure.

**Normative sources:** `docs/planning/03-System-Architecture.md` §7.1, §7.3–§7.6, §9.4–§9.5; `docs/planning/01-PRD.md` §13; ADR-006, ADR-007, ADR-010, ADR-016; `docs/compliance/09-Threat-Model.md` TM-06/TM-10/TM-12/TM-13; `docs/compliance/11-DPMP-Records.md` §6.

**Rules that never bend during an incident:** there is no administrator recovery, no support override, and no in-app access to user data. Break-glass access is MFA-protected, time-limited, logged as `ops.break_glass.access`, and **excludes editing financial rows**. Rate limits are not disabled ad hoc — if a limit needs changing, record the decision and revert after the incident. Never select or log usernames, raw IPs, tokens, cookies or request bodies; rate-limit and attempt tables contain only keyed HMAC hashes.

## 1. Detection today (monitoring delivery deferred to hosting)

Run these read-only queries through the break-glass procedure (§4). All keys are HMAC hashes; report only prefixes/counts.

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

-- Rate-limit pressure by scope (no raw identifiers)
SELECT scope,
       count(*) AS keys_in_window,
       count(*) FILTER (WHERE blocked_until > now()) AS currently_blocked,
       max(count) AS max_count
FROM auth_rate_limits
WHERE window_start > now() - interval '24 hours'
GROUP BY scope
ORDER BY currently_blocked DESC, max_count DESC;

-- Currently blocked keys (hashed; show a short prefix only, never the full hash in tickets)
SELECT scope, left(encode(key_hash, 'hex'), 12) AS key_prefix,
       window_start, count, blocked_until
FROM auth_rate_limits
WHERE blocked_until > now()
ORDER BY blocked_until DESC
LIMIT 20;

-- Sign-in failure/delay pressure and recovery-code failure volume
SELECT count(*) AS buckets_with_failures,
       count(*) FILTER (WHERE next_allowed_at > now()) AS delayed,
       max(failed_logins) AS max_failed
FROM sign_in_attempt_buckets
WHERE last_failed_at > now() - interval '1 hour';

SELECT date_trunc('hour', attempted_at) AS hour, count(*) AS failures
FROM recovery_code_attempts
WHERE attempted_at > now() - interval '24 hours'
GROUP BY 1
ORDER BY 1 DESC;

-- Auth outcomes (counts only; no targets or request bodies)
SELECT action, outcome, count(*) AS events
FROM audit_events
WHERE occurred_at > now() - interval '1 hour'
  AND action LIKE 'auth.%'
GROUP BY action, outcome
ORDER BY events DESC;

-- Break-glass access events (alert: break-glass access)
SELECT occurred_at, action, target_type, outcome, request_id, metadata
FROM audit_events
WHERE action = 'ops.break_glass.access'
ORDER BY occurred_at DESC
LIMIT 50;
COMMIT;
```

At hosting, the same signals come from provider HTTP/log metrics (status codes, route patterns only) and from these queries.

## 2. Alert: auth failures or 429 spikes

**Trigger (arch §9.4; thresholds derived — confirm):** more than 50 auth 429 responses in 5 minutes, or any scope/address hash repeatedly blocked, or more than 100 failed auth events in 10 minutes, or a failure pattern concentrated on one address hash (credential stuffing) or one username hash (targeted guessing). The architecture sets no numeric threshold; these are the M6 working thresholds.

**First response:**
1. **Identify the scope and source:** which scopes are filling (`signup.address.*`, `signin.address.*`, `security.*`, `privacy.contact.address.hour`, manual-rate/export/deletion limits)? Is it one address hash (single misbehaving client or NAT), many address hashes (distributed attempt), or one username hash (targeted)?
2. **Check provider traffic:** request rate by route pattern/status at the hosting provider (or API logs locally); confirm whether traffic is real user retries, a client retry loop after a cold start, or abuse.
3. **Check the trusted-proxy configuration:** address limits must use the real client address after trusted-proxy normalization; only trusted proxy hops are accepted (arch §7.3). A misconfigured proxy makes every request look like one address (false 429s) or lets a spoofed forwarding header bypass limits (real abuse). Confirm before tuning anything.
4. **Confirm non-enumeration:** every auth response (except the accepted signup `USERNAME_TAKEN`) is identical for known and unknown usernames, including 429s and timing; recovery-code failures never block a username (D2); a blocked request does not increment the counter. If any response differs, treat as a code defect and escalate.
5. **Do not:** raise/disable limits, block usernames by hand, or add an ad-hoc IP block in the database during the incident. If abuse persists, record the decision with the controller and apply a provider-level mitigation; document and revert.

**Escalation:** controller (SEV2; SEV1 if credential stuffing succeeds, a key is suspected compromised, or enumeration beyond signup is found → §3 and [breach-notification.md](breach-notification.md)).

**Resolution/verification:** 429/failure rates return to baseline; the triggering hashes and scope explain the spike; no enumeration regression; legitimate users' retry-after works; incident note recorded. During review, confirm the rate-limit matrix and `Retry-After` behaviour are unchanged.

## 3. Alert / incident: token/session incident

**Scope:** suspected stolen session cookie, leaked trusted-device or recovery-code material, compromised server secrets, or anomalous session/revocation activity. There is **no administrative login or password-reset path** (ADR-007); the procedures below revoke credentials and rotate secrets, they do not impersonate users.

### 3.1 Classify and contain

| Scenario | Containment |
|---|---|
| **Single user's session cookie suspected stolen** | User (or break-glass on their behalf) revokes sessions/devices: `DELETE /sessions/{id}` for each session (or all via `app_auth` SQL below), `DELETE /trusted-devices/{id}` for remembered devices, then `POST /security/password` to rotate the session, revoke every other session and device, and reissue recovery codes. If the password itself may be compromised, also `POST /auth/recovery` first (revokes all sessions/devices, cancels pending device reset, rotates codes) or have the user change the password immediately after sign-in. |
| **Broad session/token compromise (e.g. signing/derivation secret exposure)** | Revoke all sessions, all trusted devices and all unused recovery codes using the break-glass `app_auth` transaction below; rotate the affected server secrets (§3.2); redeploy; notify users in-app (see [breach-notification.md](breach-notification.md) if personal data may have been accessed). |
| **Stolen trusted-device token** | Revoke the device (`DELETE /trusted-devices/{id}` or SQL); cancel/expire any pending device-reset request — revoking the device makes completion impossible because completion requires a valid device token, and the expiry job moves it to `EXPIRED`; do not hand-edit `device_reset_requests` (`guard_device_reset` enforces transitions). |
| **Recovery-code compromise** | Rotate codes via `POST /security/recovery-codes` (requires the current password) or password change; codes are single-use and hashed with the recovery pepper. |
| **Server secret exposure** | Rotate the affected secrets (§3.2), redeploy, then mass-revoke sessions/devices/codes as above. |
| **Database role credential exposure** | Follow [worker-jobs.md](worker-jobs.md) §7 (rotate login-role passwords, terminate the role's sessions, assess audit/erasure tables). |

### 3.2 Revocation procedure (which endpoints / roles)

**Product endpoints (all run under `app_auth`):** `DELETE /session` (current session), `DELETE /sessions/{id}`, `DELETE /trusted-devices/{id}`, `POST /security/password` (current + new password; revokes all other sessions and every trusted device, rotates the current session in place, revokes and reissues recovery codes), `POST /security/recovery-codes` (password-confirmed rotation), `POST /auth/recovery` (recovery code; revokes all sessions and trusted devices, cancels a pending device reset, rotates codes, creates no session), `POST /profile/deletion` (the user's own closing flow — not an incident tool). All are rate-limited (reauthentication/password/recovery regeneration 5 per session per 15 minutes and 20 per address per hour; recovery-code entry 30 failed per address per 24 h).

**Mass revocation (incident only, break-glass, `app_auth` role):** use when the user cannot sign in or when many users are affected. This touches identity tables only — no financial rows.

```sql
BEGIN;
SET LOCAL ROLE app_auth;
SET LOCAL statement_timeout = '30s';
-- Optional scoping for a single user: add "AND user_id = '<uuid>'" to each statement.
UPDATE sessions        SET revoked_at = now() WHERE revoked_at IS NULL;
UPDATE trusted_devices SET revoked_at = now() WHERE revoked_at IS NULL;
UPDATE recovery_codes  SET revoked_at = now() WHERE revoked_at IS NULL AND used_at IS NULL;
COMMIT;
```

(Recovery codes already used have both `used_at` and `revoked_at` set and are excluded by the CHECK constraint.) Pending device-reset requests cannot complete once the device and sessions are revoked; leave them for the expiry job. Record the action in the incident log and ensure the break-glass audit event (§4) exists; do not hand-edit financial tables, `password_hash`, or `users` here.

**Force password change:** the product deliberately has **no** administrator forced-password-change flag, no admin recovery and no support override (ADR-007). Containment is revocation of sessions, devices and recovery codes plus an in-app notice instructing the user to sign in with their existing password and change it via `POST /security/password` (or use a recovery code via `POST /auth/recovery`). Because there is no email/phone channel, a user who does not sign in cannot be reached; record this limitation in the incident note and escalate to the controller. Do not edit `password_hash` directly.

### 3.3 Secret rotation (`apps/api/src/config/api-config.ts`, `.env.example`)

Keys are outside the database and repository; each is at least 32 bytes (`openssl rand -base64 48`). There is no key-version column (documented open gap in the threat model TM-12), so rotation has defined effects:

| Secret | Effect of rotation | Procedure |
|---|---|---|
| `SESSION_SERVER_KEY` | CSRF tokens are `HMAC-SHA-256(SESSION_SERVER_KEY, sessionToken)`. Rotating invalidates currently derived CSRF tokens: open pages receive 403 `CSRF` on their next unsafe request until they call `GET /session` again. Existing sessions stay valid. | Rotate in the hosting environment, redeploy/restart API, confirm `GET /session` returns fresh tokens and a test unsafe request succeeds. |
| `RECOVERY_PEPPER` | Existing recovery-code hashes were computed with the old pepper and stop verifying: **all unused recovery codes become invalid**. | Rotate only on suspected compromise. After redeploy, affected users must sign in with their password and regenerate codes via `POST /security/recovery-codes`; issue an in-app notice. Record the mass code invalidation as an incident action; there is no dual-key acceptance. |
| `RATE_LIMIT_HMAC_KEY` | Keys in `auth_rate_limits`, `sign_in_attempt_buckets`, `recovery_code_attempts` (and keyed usage limits) no longer match; existing counters/blocks become unreachable (effectively reset) and purge under the 30-day retention. Raw addresses/usernames remain unexposed. | Rotate on suspected compromise; deploy; monitor §2 closely for a short abuse window. |
| Database login passwords | See [worker-jobs.md](worker-jobs.md) §7. | `ALTER ROLE ... PASSWORD`, terminate that role's sessions, update the environment, redeploy, verify. |

### 3.4 Escalation and verification

**Escalation:** controller immediately; legal reviewer whenever personal data or a secret may have been accessed (open [breach-notification.md](breach-notification.md)). **Resolution/verification:** all affected old sessions fail with 401 (test with a saved stale cookie if available); revoked devices cannot complete a reset; rotated secrets are live and old secrets removed from the environment; affected users can sign in normally; audit events exist for the incident actions; post-incident note recorded.

## 4. Break-glass access (logged, MFA-protected procedure)

**Rule (arch §7.5, §9.5):** the product owner has no in-app access to user data. Operator access to production data is limited to a logged, MFA-protected, time-limited break-glass procedure; operator access from outside Singapore is break-glass only and logged; the procedure **excludes editing financial rows** (accounts, categories, tags, ledger accounts, transactions, postings, transaction tags, budgets, corrections, manual rates, drafts, idempotency keys). Audit history is available only through this procedure. The migration/owner connection is never used by the running app.

**Alert specification — break-glass access**

- **Trigger:** any `ops.break_glass.access` audit event (or an operator access log entry without a matching audit event — that is itself an incident).
- **Detection today:** the `ops.break_glass.access` query in §1 and the operator access log; at hosting, alert on this event.
- **First response:** notify the controller; review the recorded action, target and duration against the approved request; confirm the `ops.break_glass.access` audit event exists with the right outcome and metadata; confirm the access window is closed.
- **Escalation:** controller (SEV2 if unexplained; SEV1 if financial rows were edited or data moved out → breach runbook).
- **Resolution/verification:** access reviewed and closed, audit event confirmed, no unapproved scope or duration, access window expired, review note recorded.

**Procedure:**

1. **Request and approve.** The controller records the reason (`reason_code`), the narrow scope (for example `erasure_jobs_read`, `audit_review`, `incident_sessions_revoke`), the target user ID if one user is in scope, and a time limit (minutes) before access starts. Emergency use is logged retrospectively by the same fields as soon as it is safe.
2. **Authenticate with MFA.** Use the separate operator credential (never the app runtime credential, never a shared credential), with the hosting/provider MFA enabled. Confirm MFA is enforced for the session.
3. **Work read-only unless the approved incident action requires otherwise.** Wrap inspection in `BEGIN READ ONLY; SET LOCAL statement_timeout = '5s'; ... COMMIT;`. Only the specific identity-table incident actions in §3.2 are permitted writes; financial tables are never written or deleted under break-glass.
4. **Minimise what you view.** Return counts/states/ids as written in these runbooks; do not select free text, usernames, payees, notes, amounts, tokens or privacy-request `contact`/`message` unless the approved scope specifically requires a row (for example handling a privacy request) and the controller has approved it. Do not copy data to a local machine or export it.
5. **Close the session** when done; revoke the access window/session at the provider.
6. **Record the audit event** in `audit_events`. Required fields: `action = 'ops.break_glass.access'`, `target_type = 'user'` (registered pair), `target_id` = the affected user when one user was in scope (nullable for systemic inspection), `outcome = 'SUCCESS'` (use `DENIED`/`FAILURE` for refused attempts), a generated `request_id`, and metadata using **only** allow-listed keys (`reason_code`, `scope`, `result_code`, `method`, `count`; strings ≤ 100 chars). Example (run under `lifecycle_worker`, which has INSERT on `audit_events` and BYPASSRLS):

```sql
BEGIN;
SET LOCAL ROLE lifecycle_worker;
INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, request_id, metadata)
VALUES (NULL, 'ops.break_glass.access', 'user', $1, 'SUCCESS', gen_random_uuid(),
        '{"reason_code":"ERASURE_INCIDENT","scope":"erasure_jobs_read","method":"operator_sql"}'::jsonb);
COMMIT;
```

If the insert fails (`SE119`/`SE120`, unknown key), fix the metadata — never alter the audit table to make it fit (audit events are append-only, `SE121`/`SE122`).

7. **Notify and review.** Notify the controller (for alerts generated by the access) and record the review: action performed, target, duration, scope respected, audit event reference.

**What must appear in audit:** an `ops.break_glass.access` row for every access window, with `target_type = 'user'`, an outcome, timestamp, and only allow-listed metadata; plus the normal business audit events for any approved action (for example `auth.session.revoke` only when performed through the product route). Missing or unexplained break-glass access is a SEV1/SEV2 incident under the alert specification above.
