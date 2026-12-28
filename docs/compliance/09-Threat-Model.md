# Seer — Threat Model (M0)

**Owner:** Hirushikanth Vidyanandan (Product Owner) · **Status:** Draft for owner-led legal review — not legal advice · **Version:** 0.1 · **Date:** 28 December 2026

> **Draft for owner-led legal review — not legal advice.** This is a planning threat model based on the V0.2 documents (`01`–`08`). It does not replace a security review, penetration test, or legal advice. No application code, hosting provider, WORM bucket or restore drill exists yet; controls described as "planned" are design commitments until tested.

## 1. Scope, assets and actors

**Scope:** the Seer web application, API, worker, PostgreSQL database, backups/PITR, WORM erasure journal, logs/telemetry, and the browser-facing security model described in `docs/planning/03-System-Architecture.md` and `docs/planning/08-Security-and-Testing-Strategy.md`. It covers threats to personal data and ledger integrity, and privacy-compliance risks identified in the V0.2 documents.

**Assets (from `08` §2.1):**

| ID | Asset | Why it matters |
|---|---|---|
| A1 | Ledger, accounts, transactions, postings, payees, notes, tags, budgets, drafts, manual rates | Private financial history and integrity of the books |
| A2 | Passwords and password hashes, session tokens, CSRF tokens, trusted-device tokens, recovery codes | Account takeover |
| A3 | Server keys (recovery-code pepper, rate-limit HMAC key, CSRF derivation key) and database credentials/roles | Compromise could affect all users |
| A4 | Backups, PITR copies and the erasure journal | Bulk disclosure, or erased data returning |
| A5 | Privacy contact requests (`privacy_requests`: contact string, message) | Personal data supplied by people without accounts |
| A6 | Audit events, logs, metrics, error-tracking data and job records | Accountability, investigation and potential leakage |
| A7 | Account access, recoverability and service availability | Lockout, denial of service and user harm |

**Actors (from `08` §2.1):** anonymous internet user; a signed-in user targeting others; a holder of a shared or stolen device; a compromised dependency or supply chain; a leaked provider or CI credential; an operator/insider (including break-glass misuse); and external parties involved in rate fetching or provider support. Operator access is designed as break-glass only, MFA-protected and logged (`PRD` §13; `Arch` §7.5).

**Assumptions and limitations:**

- The schema suites pass locally on PostgreSQL 16.16 (187/187 assertions and 16/16 multi-session checks, 27 December 2026) and on PGlite, per `04` §7.4 and `06`; CI is not yet running (`06` open gate 1) and external WORM/backup/restore behaviour is not yet evidenced.
- Hosting, database, backup and WORM providers are **not selected** (`06` open gate 2, line 179). Region and provider terms are targets until confirmed at M0.
- Argon2id parameters are an initial benchmark point; the benchmark on the chosen host is an M1 gate (`06` open gate 5).
- "Accepted" residuals are those already recorded in `08` §2.3; other residuals remain open until the named mitigation is tested or the owner/legal reviewer decides.

## 2. Threat register (summary)

| ID | Threat | STRIDE | Primary tests / evidence | Milestone |
|---|---|---|---|---|
| TM-01 | Trusted-device takeover | Spoofing / Elevation | SEC-03, E2E-06, concurrency checks 7–8 | M1, M6, M7 |
| TM-02 | Loss of all credentials / permanent lockout | Availability | API-01, API-06 route inventory, E2E-03 | M1, M6 |
| TM-03 | Recovery-code guessing / recovery denial of service | Spoofing / DoS | SEC-04, SEC-05, SEC-13 | M1, M7 |
| TM-04 | Password guessing, weak passwords, stuffing | Spoofing | SEC-01, SEC-05, SEC-11, SEC-13 | M1, M7 |
| TM-05 | Username enumeration and auth side channels | Disclosure | SEC-05, SEC-13, API-01, API-04 | M1 |
| TM-06 | Session theft, hijack, fixation or stale session | Spoofing | SEC-02, SEC-14, API-01, API-08 | M1, M7 |
| TM-07 | XSS / script injection incl. free text, privacy form and browser extension | Elevation | SEC-07, SEC-14, E2E-08 | M1, M3, M7 |
| TM-08 | CSRF / cross-origin request | Tampering | SEC-08, SEC-03, API-01 | M1 |
| TM-09 | Argon2id memory/concurrency exhaustion | DoS | SEC-11, SEC-01, load test | M1, M7 |
| TM-10 | Rate-limit bypass, forged client IP, 429/timing leaks | Spoofing / Disclosure | SEC-10, SEC-13, SEC-05 | M1, M7 |
| TM-11 | RLS / role escape or tenant isolation failure | Disclosure / Elevation | ISO-01–ISO-06, DB-06, concurrency checks 15–16, `run.js` role checks | M0, M2, M7 |
| TM-12 | Server key, `app_auth` or database credential compromise | Elevation / Disclosure | SEC-12, secret/dependency scans, key-rotation test | M1, M7 |
| TM-13 | Break-glass / operator access misuse | Elevation / Disclosure | M7 break-glass review, `ops.break_glass.access` alert | M0, M7 |
| TM-14 | Provider or backup compromise | Disclosure / Tampering | M0 terms/restore drill, SEC-12, M7 privacy review | M0, M7 |
| TM-15 | Restore resurrects erased data | Disclosure / Compliance | OPS-01, OPS-02, concurrency checks 13–14 | M0, M6, M7 |
| TM-16 | Erasure partial failure / stuck job | Integrity / Compliance | OPS-02, E2E-09, schema erasure tests, concurrency checks 9–12 | M6, M7 |
| TM-17 | Journal/WORM unavailability or misconfiguration | Integrity / Availability | M0 bucket verification, OPS-02, restore drill | M0, M6, M7 |
| TM-18 | Sleeping free tier, cold starts, delayed jobs | Availability / Integrity | API-03, controlled-clock tests, cold-start/load test | M0, M6, M7 |
| TM-19 | Duplicate or racing writes break invariants | Tampering | API-03, DB-01a, DB-01b, concurrency checks 1–6, 16 | M0, M2 |
| TM-20 | SQL injection / unsafe raw query | Tampering | SEC-06, Semgrep CI gate | M2, M7 |
| TM-21 | Audit tampering, leakage or repudiation | Repudiation / Disclosure | DB-02, SEC-12, audit catalogue tests | M0, M2, M7 |
| TM-22 | CSV export formula injection / export overreach | Tampering / Disclosure | SEC-09, E2E-07 | M5, M7 |
| TM-23 | Malicious dependency, supply chain, CI secret leak | Elevation | CI secret/dependency scans, least-privilege CI | M0, M7 |
| TM-24 | Rate-provider response handling or outage | Tampering / Integrity | M4 contract/unit tests, missing-rate presentation | M4, M7 |
| TM-25 | Privacy contact form abuse / free-text content | DoS / Compliance | API-07, SEC-15, E2E-10 | M5, M7 |
| TM-26 | Deletion request/cancellation abuse during grace | Spoofing / Tampering | E2E-07, E2E-09, concurrency checks 9–12 | M6 |
| TM-27 | Special-category or third-party data in free text | Compliance | UI cues, E2E-10 manual check | M3, M7 |
| TM-28 | Privacy-rights, notice-version or DPMP operational gap | Compliance | E2E-10, manual legal/privacy review | M5, M7 |

## 3. Detailed threats

### TM-01 Trusted-device takeover

- **Assets:** A1, A2, A7.
- **Actor:** Someone holding a shared or stolen remembered device (or a malicious browser on it).
- **Attack path:** Device token is used to request a password reset; after 48 hours, if the owner has not noticed or cancelled, the device sets a new password and takes over the account.
- **Controls (planned/documented):** 48-hour wait, in-app banner in every active session, cancellation by successful password sign-in, recovery-code use or a pre-existing reauthenticated session; one pending request per user; request/completion limits 5 per device and 20 per address per rolling hour with a one-hour block on repeated completion failures; token is 32 random bytes stored only as a hash, expires after 90 days unused, and is not a sign-in credential; completion is one transaction that revokes every session and trusted device and rotates recovery codes; no administrator override (`PRD` §4, AUTH-4–AUTH-6 and trusted-device rules; `Arch` §7.1, §7.3, §7.4; `DB` §5.9; `ADR-007`). Attempts are audited (`auth.device_reset.*`).
- **Residual risk:** There is no out-of-band warning (no email/phone), so the banner only helps if the owner still has another active session; a stolen/shared device can take over if the owner is absent for 48 hours. Accepted residual in `08` §2.3; stronger device binding is post-MVP.
- **Verification:** SEC-03, E2E-06 (M6), SEC-05/SEC-13 for non-enumeration and limits (M1), concurrency checks 7–8 (already executed in SQL, must be re-run at API/worker level in M6); M7 security review.

### TM-02 Loss of all credentials / permanent lockout

- **Assets:** A7 (account availability).
- **Actor:** Legitimate user who loses password, recovery codes and trusted devices; or an attacker trying to exploit a recovery/support path.
- **Attack path:** User cannot authenticate; or an attacker tries to social-engineer an administrator reset.
- **Controls:** Recovery codes (single-use, never expiring, shown once, hashed) and trusted-device recovery only; no administrator-assisted recovery, knowledge questions, claim codes, TOTP or passkeys in MVP; signup tells the user that loss of all credentials means permanent loss; no in-app support override (`PRD` §2, §4; `Arch` §7.4; `ADR-007`).
- **Residual risk:** Permanent loss of access is possible and accepted (`08` §2.3). No support channel exists to attack, but also none to help.
- **Verification:** Route inventory check in API-01/API-06 against the OpenAPI operation list (M1/M7); E2E-03; signup warning text reviewed in M3/M7.

### TM-03 Recovery-code guessing / recovery denial of service

- **Assets:** A1, A2, A7.
- **Actor:** Anonymous internet user; distributed attacker; stranger trying to lock a victim out.
- **Attack path:** Guess recovery codes; flood failed recovery attempts to trigger a block on the victim's address; exploit response/timing differences for unknown usernames.
- **Controls:** About 10 codes, each 16 random bytes (128-bit) shown once as 26 Base32 characters; only peppered HMAC-SHA-256 hashes stored; single-use; failures limited to 30 per network address in a rolling 24 hours with a one-hour block; failures never block a username (D2 dropped); dummy verification for unknown usernames and unknown failures count toward the address limit; failures during a block are not recorded; failures recorded with keyed username/address hashes (`PRD` AUTH-3, AUTH-6; `Arch` §7.3, §7.4; `DB` §5.9; `Security` §10 D2). A successful entry rotates the whole set.
- **Residual risk:** A distributed attack from many addresses is resisted by code entropy rather than a per-username counter; a shared/NAT address can be blocked as a denial-of-service side effect; recovery codes never expire by design.
- **Verification:** SEC-04, SEC-05, SEC-13 (M1/M7); retention of attempt rows (30 days) covered by controlled-clock integration tests in M1/M6; `run.js` already covers recovery-code constraints.

### TM-04 Password guessing, weak passwords, credential stuffing

- **Assets:** A1, A2.
- **Actor:** Anonymous internet user; distributed attacker; signed-in attacker trying to change password/reauthenticate.
- **Attack path:** Guess or stuff passwords; test obvious passwords containing the username; exploit unlimited reauthentication or password-change attempts.
- **Controls:** Passwords 15–64 Unicode code points after NFC, no silent truncation/composition rules; Argon2id; limited built-in check rejects a password containing the username case-insensitively or on a small built-in obvious-password list (D1; no downloaded blocklist); after 5 consecutive failures progressive delay 2 s doubling to 15 min with ±20% jitter, shared bucket for known and unknown usernames keyed by username/address HMACs, reset on success or after 30 minutes; address limits 30 sign-ins/minute and 300/hour; reauthentication/password/recovery-code regeneration limited to 5 per session per 15 minutes and 20 per address per hour; 429 with `Retry-After`; no hard username lock (`PRD` AUTH-1, AUTH-2, AUTH-5; `Arch` §7.1, §7.3; `DB` §5.9; `Security` §3).
- **Residual risk:** No breached-password or large blocklist checking in MVP (`PRD` §2); a user-chosen passphrase not on the small list can still be weak; distributed guessing below address limits relies on password entropy and provider-level protection; legitimate parallel logins can get 429.
- **Verification:** SEC-01, SEC-05, SEC-11, SEC-13, unit tests for delay formula (M1); Argon2 benchmark and load test (M1/M7).

### TM-05 Username enumeration and authentication side channels

- **Assets:** A1, A2, A7 (username list and account existence).
- **Actor:** Anonymous internet user.
- **Attack path:** Compare status, body, headers, timing or 429 behaviour between known and unknown usernames; use sign-up to discover taken usernames.
- **Controls:** Generic responses and dummy verification/timing for sign-in, recovery, device-reset, reauthentication and password-change paths; shared buckets; errors do not reveal username/password/token state (`PRD` AUTH-1; `Arch` §6.3, §7.4; `Security` T05). Sign-up deliberately reveals taken usernames (unique usernames) but is rate-limited to 5 per address/hour and 20 per address/day with a one-hour block; documentation records this as the accepted enumeration point (`PRD` §4; `Arch` §7.3; `Security` §2.3).
- **Residual risk:** Username existence is disclosed at sign-up (accepted); side-channel equivalence requires statistical testing and careful implementation of dummy hashing; address-limit 429s are shared by design but still require correct implementation.
- **Verification:** SEC-05, SEC-13, API-01, API-04 (M1/M7); test thresholds/sample size to be recorded in security notes.

### TM-06 Session theft, hijack, fixation or stale session

- **Assets:** A1, A2, A7.
- **Actor:** Attacker with a stolen cookie/token, shared device or access to browser storage; network attacker.
- **Attack path:** Steal or fix a session; reuse after logout/password change/recovery/deletion/revocation; wait out or bypass idle/absolute expiry; reuse an old CSRF token; exploit a stale session during a deletion grace period or device-reset wait.
- **Controls:** 32 random bytes, only SHA-256 hash stored; `__Host-seer_session; Path=/; Secure; HttpOnly; SameSite=Lax` with no `Domain`; idle 7 days, absolute 30 days; new session on sign-in; in-place token/CSRF rotation on reauthentication/password change preserving `created_at`; logout and revocation; password change revokes other sessions and every trusted device; recovery/device-reset completion/deletion request revoke all sessions and trusted devices; CSRF token derived per session and checked; `Cache-Control: no-store` on private responses; secrets redacted from logs; lazy expiry checked on read and write; hourly expiry job (`PRD` AUTH-4; `Arch` §7.1, §7.2, §9.1, §9.6; `DB` §5.9; `ADR-006`).
- **Residual risk:** A stolen cookie that keeps being used can remain valid until idle/absolute expiry or revocation; no device binding; browser compromise/XSS/extension defeats cookies (accepted). Old sessions from before a device-reset request can cancel it only after recent reauthentication (by design).
- **Verification:** SEC-02, SEC-14, API-01, API-08 (M1); controlled-clock tests for idle/absolute expiry and lazy expiry (M1/M6); M7 browser header/cookie review.

### TM-07 XSS / script injection (free text, privacy form, device name, exports UI)

- **Assets:** A1, A2 (via script running as the user), A5, A7.
- **Actor:** Anonymous or signed-in attacker submitting script payloads; malicious browser extension; compromised dependency.
- **Attack path:** Store script in payee, notes, tags, account/category names, trusted-device name/platform, privacy contact message or other displayed text; imply script execution in another user's browser (or same user's); use inline scripts/third-party scripts or weaken CSP.
- **Controls:** React escaping; strict self-only CSP (`default-src 'self'`, no inline scripts/styles, no third-party fonts/analytics, `object-src 'none'`, `frame-ancestors 'none'`, etc.); HSTS, nosniff, no-referrer, COOP/CORP, Permissions-Policy; no CORS; HttpOnly session cookie; request body limit 32 KB and draft payload validated/re-validated (16 KB); field length caps (payee 120, notes 1000, tag 50, account/category 100, device name 64, platform 100, privacy contact 200, message 4000); tasks that render user text use React escaping (`Arch` §7.2, §6.3; `DB` §3.1–3.2; `PRD` §12; `Security` T09).
- **Residual risk:** An XSS or malicious browser extension/same-origin script can act as the signed-in user; CSRF does not defend same-origin script. Browser-extension compromise is accepted (`08` §2.3). CSP weaknesses must be caught by SEC-07/SEC-14.
- **Verification:** SEC-07, SEC-14, E2E-08 (M1/M3/M7); ZAP and dependency scans (M7); manual review of rendering of privacy request messages in operator tooling (not yet designed).

### TM-08 CSRF / cross-origin requests

- **Assets:** A1, A2, A7.
- **Actor:** Malicious third-party site or network attacker.
- **Attack path:** Induce a signed-in browser to send state-changing requests; exploit missing Origin/CSRF checks on public, auth, device or financial routes; abuse a missing reauthentication check on sensitive operations.
- **Controls:** For browser sessions, `X-CSRF-Token` derived as `HMAC-SHA-256(serverKey, sessionToken)`, only its SHA-256 hash stored, constant-time match, returned only by same-origin `GET /session`; all unsafe methods require same-origin `Origin`, including public/auth/device requests; no Referer fallback; SameSite=Lax; no CORS; same-origin app only; sensitive routes require recent reauthentication (15 minutes) (e.g., profile deletion, password change) (`PRD` AUTH-4, AUTH-5, §4 trusted-device rules; `Arch` §6.3, §7.1; `ADR-006`).
- **Residual risk:** Misconfiguration of allowed origin or trusted proxy could weaken checks; same-site subdomain attacks are mitigated by `__Host-` cookie (no Domain) but require deployment discipline; CSRF does not stop XSS.
- **Verification:** SEC-08, SEC-03, API-01 (M1); E2E-06/E2E-07 (M6/M7); M7 header/CSP verification.

### TM-09 Argon2id memory/concurrency exhaustion

- **Assets:** A7 (availability), A2 (if authentication is bypassed during overload).
- **Actor:** Anonymous attacker or botnet; burst of legitimate logins.
- **Attack path:** Flood signup/sign-in/recovery/device-reset/password-change endpoints to trigger many 64 MiB hash computations and exhaust instance memory.
- **Controls:** Argon2id v1.3 with benchmarked parameters starting at 64 MiB, 3 iterations, parallelism 1; process semaphore of 2 concurrent hashes per instance; requests that cannot acquire a permit within 100 ms get 429 with `Retry-After: 1`; sign-up/sign-in/recovery/reauthentication/password-change rate limits and progressive delay; password length capped at 64 code points; counters in PostgreSQL not instance memory; lazy expiry; per-instance cap documented under ADR-017 (`PRD` AUTH-2; `Arch` §7.1, §7.3; `Security` §3; `ADR-006`, `ADR-017`).
- **Residual risk:** Per-instance cap is not global on serverless hosting (ADR-017); a distributed flood can still consume provider capacity/cost; benchmark must confirm parameters on the chosen host; legitimate concurrent sign-ins may receive 429.
- **Verification:** SEC-11, SEC-01 (M1); Argon2 benchmark recorded on host (M1 gate); M7 load test at 50 concurrent users (and cold start); confirm 429 `Retry-After` and memory behaviour.

### TM-10 Rate-limit bypass, forged client IP and 429/timing leaks

- **Assets:** A2, A7, A1.
- **Actor:** Anonymous internet user; attacker behind proxies.
- **Attack path:** Spoof `X-Forwarded-For`/`Forwarded`/`X-Real-IP` or bypass the host proxy; use multiple addresses to evade limits; use differing 429 behaviour to enumerate users.
- **Controls:** Rate limits keyed per production client IP after trusted-proxy normalization; only trusted proxy hops accepted; counters in PostgreSQL with atomic updates; HMAC keys; blocked requests do not increment counters; shared known/unknown username behaviour; 429 includes remaining wait; `Retry-After`; limits matrix in `Arch` §7.3 covers sign-up, sign-in, hash work, reauth/password, recovery code, device reset, export, deletion, manual rates, privacy form and authenticated reads/writes.
- **Residual risk:** Misconfigured proxy trust or direct origin exposure would allow bypass; distributed IPs can evade per-address limits; NAT/shared addresses cause collateral 429s; implementation must confirm `Retry-After` accuracy.
- **Verification:** SEC-10, SEC-13, SEC-05, API-01 (M1/M7); provider network configuration review (M0/M7).

### TM-11 RLS / role escape or tenant isolation failure

- **Assets:** A1, A2, A3, A5, A6.
- **Actor:** Signed-in user targeting another user; anonymous attacker via an API bug; malicious insider with a request credential; compromised dependency.
- **Attack path:** Guess IDs or inject another user's IDs; exploit an API/repository that omits ownership; abuse `app_auth`'s `BYPASSRLS` to reach financial tables; leak `app.user_id` via pool reuse or missing context; use `SET ROLE` to escalate to `eraser`/`lifecycle_worker`; execute `erase_user_data` from a request role.
- **Controls:** Five `NOLOGIN` roles; production login roles members of exactly one; `app_user` with forced RLS on every tenant table and `app.user_id` from the verified session only (never request JSON); `SET LOCAL ROLE app_user` + `SET LOCAL app.user_id` in the work transaction; pool reset/`DISCARD ALL`; `app_auth` has no financial-table grants; column-limited `users` grants hide `password_hash`; `app_user` cannot read audit/erasure/rate-limit/privacy-request tables; `eraser` EXECUTE only; no route can select `eraser`; composite ownership foreign keys and ownership triggers; deterministic SQLSTATE error mapping without DB messages; `PrivacyRequest` forced RLS with no policies (`Arch` §4, §6.5, §7.5; `DB` §4.1–4.3, §5.1; `ADR-010`; `Security` ISO-01–ISO-06).
- **Residual risk:** Migration/CI drift, misconfigured grants, a bug in a `BYPASSRLS` service role, connection-pool misconfiguration, or compromise of the migration/owner credential would defeat the boundary; `app_auth` deliberately has broad identity access for all users (must stay identity-only). Local suites passed but CI is not yet running (`06` open gate 1).
- **Verification:** ISO-01–ISO-06, DB-06 (M0/M2/M7); `run.js` role/RLS assertions and `concurrency.js` checks 15–16 (already pass locally; must pass in pinned PostgreSQL 16 CI); extended API-level cross-user tests (M2); grant/RLS schema drift check in CI (M0/M7).

### TM-12 Server key, `app_auth` or database credential compromise

- **Assets:** A1–A6.
- **Actor:** External attacker who steals a secret; insider; leaked CI/provider credential; compromised dependency.
- **Attack path:** Obtain recovery-code pepper, rate-limit HMAC key, CSRF derivation key or database login credentials; use `app_auth` to read credential rows/rate data or perform security operations for all users; forge CSRF tokens or correlate HMACs; access database directly.
- **Controls:** Keys kept outside the database and repository; separate key material for recovery-code HMAC, rate-limit HMAC and CSRF derivation (`Security` §3); secret scanning, lockfiles, dependency scanning, least-privilege CI; no secrets in logs; passwords/tokens stored only as hashes; `app_auth` limited to identity/security tables and security routes; distinct pools (app_user 10, app_auth 4, worker 2); DB roles least privilege; break-glass separate from app credentials; session/token incident runbook covers revoking sessions, rotating signing/pepper secrets and forcing password change (`Arch` §4, §7.1, §7.5, §9.2, §9.4).
- **Residual risk:** Key-version and rotation procedure is called for in `Security` §3 but is **not yet recorded in Architecture/ADR-006** (open gap); rotation of the recovery-code pepper invalidates existing recovery codes unless handled; key compromise could affect all users; `app_auth` credential compromise exposes credential/rate tables and allows security-route abuse until contained.
- **Verification:** SEC-12, secret scanning/gitleaks, Semgrep, OSV/dependency scan (CI gates); M7 security review of keys, rotation runbook and least-privilege CI; key-rotation test once procedure exists (`Security` §6 note).

### TM-13 Break-glass / operator access misuse

- **Assets:** A1, A2, A5, A6.
- **Actor:** Product owner or operator; attacker who compromises operator credentials/MFA; insider.
- **Attack path:** Use routine or emergency production access to read ledger/credential data, alter rows, or access from outside Singapore; repudiate actions; bypass application no-admin design.
- **Controls:** No in-app operator access to user data; break-glass production access requires MFA, is time-limited, logged as `ops.break_glass.access` and excludes editing financial rows; migration/owner connection not used by the running app; operator access from outside Singapore is break-glass only and logged; break-glass alert notifies controller and is reviewed; audit events are append-only and operator read is break-glass-only; no administrator recovery path (`PRD` §3, §13; `Arch` §7.5, §7.6, §9.4, §9.5; `DB` §4.3; `Security` §2.2–2.3).
- **Residual risk:** The owner/operator is a single trusted person; approval, duration limits, credential custody and break-glass console design are **not yet specified**; a compromised owner credential could bypass DB roles via owner/migration access; "excludes editing financial rows" must be enforced by role and tested, not just policy. Follow-up in `Security` §2.3 says add explicit cases when implemented.
- **Verification:** M7 security review of break-glass MFA/logged process (also M0/M2 when designed); audit catalogue and alert review; access to `audit_events` requires break-glass; SEC-12; confirm no admin route in API-01/API-06; control of owner/migration credential.

### TM-14 Provider or backup compromise

- **Assets:** A1, A2, A3, A4, A5, A6.
- **Actor:** Compromised hosting/database/backup/object-storage/logging provider; leaked provider credential; malicious insider; attacker exploiting provider misconfiguration (public bucket, snapshot exposure, log egress).
- **Attack path:** Read or copy database/backups/logs; delete backups/WORM objects; alter environment variables/keys; move data outside Singapore; observe plaintext during request processing or restore; exploit free-tier terms/region limitations.
- **Controls:** M0 provider/terms gate: commercial use, Singapore region for compute/DB/backups/WORM/logs, backup/PITR and Object Lock retention required; encrypted daily backups (30 days) and PITR (7 days, RPO ≤15 min, RTO ≤4 h); separate backup credential from app and backup account cannot delete WORM objects; WORM bucket separate from DB backups; logs/metrics same region and redacted, no ledger values/payees/notes/usernames/raw IPs/tokens/cookies/bodies, raw provider access logs reduced/deleted within 7 days, metrics ≤90 days; error tracking scrubs query strings/headers/bodies; no user identifiers to rate provider; data minimisation (no email/phone/real name); least privilege roles; processor agreements and transfer instrument required before production data (`PRD` §13, §14; `Arch` §3, §7.2, §9.3–9.5; `ADR-015`; `06` M0 lines 41–42).
- **Residual risk:** Provider insider/zero-day, government access requests, key custody, encryption-at-rest details, provider support staff access and subprocessor locations are unverified until providers are selected and assessed; free tiers may lack controls; logs/error tracking may leave region if not configured; backup deletion/immutability beyond WORM is not specified. `06` open gate 2/3.
- **Verification:** M0 hosting/terms and restore drill; SEC-12 no sensitive data in logs/metrics; M7 privacy review of providers/agreements/TRA and breach runbook; provider incident exercise; retention/purge checks (M6).

### TM-15 Restore resurrects erased data

- **Assets:** A1, A4, A6.
- **Actor:** Failure/restore event; attacker who deletes rows or forces a restore; operator making a restore error.
- **Attack path:** Restore a backup or PITR snapshot taken before erasure, bringing back the deleted profile and its ledger/sessions; serve restored traffic before reconciliation.
- **Controls:** Journal → erase → acknowledge protocol; external WORM journal outside primary DB and backups; restore in isolated environment blocked from traffic; read journal and re-apply every entry: recreate missing job through pending/journaled using existing version, run `erase_user_data` under `eraser`, acknowledge; zero-residual check (cannot sign in, no residual ledger/draft/session/device/audit identity) before traffic; `ops.backup.restore` audit; journal and completed job retained 35 days; journal object Object Lock retention 35 days; reconcile read-back; documented runbook (`PRD` §13 closing a profile; `Arch` §8.2–8.3, §9.3; `DB` §5.11, §7.1; `ADR-011`).
- **Residual risk:** Control depends on the WORM store actually surviving backups, provider Object Lock semantics, and the restore drill being real (not just local SQL). **Retention arithmetic needs correction/confirmation:** daily backups 30 days plus PITR 7 days exceed the 35-day journal/job retention described as covering the longest backup lifetime (`Arch` §8.2 step 4; `PRD` §13). If a 37-day-old PITR point still exists after the 35-day journal is deleted, a restore could resurrect an erased profile with no journal entry. WORM/Object Lock not yet verified (`06` open gate 3).
- **Verification:** OPS-01, OPS-02 (M0 first drill, M6, M7); concurrency checks 13–14 (job purge vs acknowledgement); M0 bucket/retention verification; zero-residual automated check in restore drill.

### TM-16 Erasure partial failure / stuck job

- **Assets:** A1, A4, A7; compliance with erasure duties.
- **Actor:** Worker failure, DB error, WORM outage, operator error; attacker who triggers/stalls jobs.
- **Attack path:** Journal succeeds but DB erase fails halfway (partial delete); job stuck in `JOURNAL_PENDING`, `JOURNALED` or `DB_ERASED`; operator manually deletes job; user remains suspended indefinitely; erased data persists.
- **Controls:** Job state machine only `JOURNAL_PENDING → JOURNALED → DB_ERASED → COMPLETE`; journal written/acknowledged before delete; `erase_user_data` is a single-transaction `SECURITY INVOKER` function under `eraser` that refuses unless job is `JOURNALED` and rolls back all deletes and state change on failure; child deletes explicit in FK order so no cascade runs under another role; retries with capped backoff, `attempts`/`last_error` visible; alerts if pending/journaled >1 hour or `DB_ERASED` without acknowledgement >6 hours; runbook says do not manually delete a job; completed job deletion only after 35 days via `lifecycle_worker` trigger; suspended profile returns 423; deletion grace expires only after 30 days (`PRD` §13; `Arch` §8.1–8.2, §9.4; `DB` §5.11; `ADR-011`).
- **Residual risk:** On a sleeping free tier jobs may run late (ADR-017); monitoring/alerts and the worker are not implemented yet; an outage could leave a user suspended/no erasure for longer than the alert threshold; `last_error` must not leak sensitive data; no user-facing status channel beyond suspension.
- **Verification:** OPS-02, E2E-09 (M6/M7); schema erasure tests in `run.js`; concurrency checks 9–12 (deletion scan vs cancellation, worker claims); controlled-clock retry/failure tests; alert/runbook test (M6).

### TM-17 Journal / WORM unavailability or misconfiguration

- **Assets:** A4; erasure evidence; ability to erase safely.
- **Actor:** Provider outage/misconfiguration, attacker deleting/overwriting objects, operator error, provider terms change.
- **Attack path:** WORM bucket unavailable, Object Lock not enabled/retention wrong, bucket not in Singapore, object write succeeds but receipt lost, read-back fails, lifecycle rule deletes early, or provider cannot provide versioning; erasure stuck or journal lost.
- **Controls:** Deterministic object key `erasure/<user_id>.json`; conditional create; idempotent PUT; receipt/version recorded only then `JOURNALED`; separate read-back reconciler before `COMPLETE`; Object Lock retention 35 days; bucket outside primary DB/backups; backup account cannot delete WORM objects; read-back failure alerts/retries; put/read-back, retention and backup/restore must be proven in M0/M6 drills; free tier without Object Lock retention rejected (paid fallback) (`Arch` §8.2–8.3, §9.3, §9.5; `06` open gate 3; `ADR-011`, `ADR-015`).
- **Residual risk:** Provider not selected; Object Lock semantics untested; a provider free tier may not support Object Lock or 35-day retention; if WORM is down, erasures remain pending (safe but delayed); no backup copy of journal is described (by design it must survive restores).
- **Verification:** M0 WORM bucket verification; OPS-02; restore drill; provider terms/region review; `run.js` proves state/role checks only (not external object storage) (`DB` §7.4).

### TM-18 Sleeping free tier, cold starts, delayed or missed jobs

- **Assets:** A1–A7; availability; timely expiry, erasure and retention.
- **Actor:** Provider scheduler/sleep behaviour; attacker exploiting stale rows or cold-start behaviour; legitimate user timing out and retrying.
- **Attack path:** Client retries a timed-out write and duplicates it; stale session/device/reset/draft/idempotency row is acted on after expiry; deletion/retention/audit purges and backups miss schedules; alerts missed; banner/notice late; public endpoint manipulated to trigger jobs.
- **Controls:** Accepted under ADR-017 with conditions: clients use generous timeouts and retry writes with the same idempotency key; lazy expiry checked on read and write for sessions, devices, reset requests, drafts and idempotency keys; retention and deletion correctness never depend on purge timing; idempotent single-run erasure may do journal → erase → acknowledge in one daily run; advisory locks/row locks prevent duplicates; alerts use provider expected cadence; no public endpoint triggers jobs; counters in PostgreSQL; rate limits per instance clarified; 99% target after warm-up (`PRD` §14; `Arch` §9.1, §9.6; `ADR-017`; `Security` §3).
- **Residual risk:** Accepted residual: cold starts, late jobs and slower first requests; on free tiers backup/PITR restore windows and accepted sleep/job limits must be confirmed at M0; a delayed erasure job leaves the user suspended longer; erasure/retention/audit schedules are targets not guarantees; availability target measured after warm-up.
- **Verification:** M0 hosting terms/limits; API-03 retry/idempotency; controlled-clock integration tests for lazy expiry in M1/M2/M6; cold-start/load test M7; erasure single-run test M6; verify no public trigger route in API-01/API-06.

### TM-19 Duplicate or racing writes break ledger invariants

- **Assets:** A1.
- **Actor:** Legitimate user retrying/timing out; concurrent attacker/session; buggy client.
- **Attack path:** Retry creates duplicate transaction/refund/reversal/correction; two concurrent reversals/refunds/corrections/postings/archives race; device-reset completion races cancellation; deletion scan races cancellation; acknowledgement races purge.
- **Controls:** Scoped `Idempotency-Key` required on 28 starred operations, checked first under `app_user`, same-hash replay with stored status/body (204 null body), different hash 409, expired keys ignored/deleted before reuse, 7-day expiry; `transactions` has no idempotency columns; row locks (`FOR UPDATE` on original transaction, `FOR SHARE` on referenced accounts/categories/tags in ID order), deferred correction constraint, partial unique indexes (`one_reversal`, one correction per reversal/replacement, one budget, one pending device reset, etc.); atomic transactions; audit written in same transaction (`PRD` TXN-8; `Arch` §6.1–6.2, §6.5; `DB` §5.4–5.7, §6.1; `ADR-003`, `ADR-004`, `ADR-016`).
- **Residual risk:** Implementation errors in idempotency order/locking or worker claims; API-level race coverage still to be added (`04` §7.4; `06` M0 line 37–38); timeouts on sleeping hosts increase retry volume.
- **Verification:** API-03 (M2); DB-01a/DB-01b, DB-02, DB-03 (M0/M2); 16 concurrency checks already executed locally, must stay green in pinned PostgreSQL 16 CI and be extended with API-level races (M2/M6); run.js 187 assertions.

### TM-20 SQL injection / unsafe raw SQL

- **Assets:** A1–A6.
- **Actor:** Anonymous or signed-in attacker supplying text, filters, cursors, identifiers.
- **Attack path:** Inject SQL into raw queries (reports, search, rate lookup, maintenance) or role/context concatenation; exploit unsafe Prisma raw APIs.
- **Controls:** Prisma typed queries plus hand-written raw SQL with bound parameters only; `SET LOCAL`/`SET LOCAL ROLE` via fixed whitelist and bound `set_config('app.user_id', $1, true)`, no string concatenation (`Security` §4); strict input validation (unknown fields rejected, money/date formats, cursor validation, literal search escaping `%`, `_`, `\`); static analysis (Semgrep) forbids `$queryRawUnsafe`, `$executeRawUnsafe`, `Prisma.raw` with untrusted input and unsafe role concatenation; stable SQLSTATE error mapping without DB messages (`Arch` §6.3–6.4; `DB` §6, §7.3; `Security` §5).
- **Residual risk:** A missed raw query or migration script outside the static gate; dependency-level injection; owner/migration tooling. CI static gate not yet running.
- **Verification:** SEC-06 (M2/M7); Semgrep/static checks every push (M0); API tests for injection strings in every text/filter/cursor/identifier field; M7 security review.

### TM-21 Audit tampering, leakage or repudiation

- **Assets:** A6, A1, A2, A5.
- **Actor:** Malicious insider/operator; attacker with request role or SQL injection; user disputing an action.
- **Attack path:** Modify/delete audit history; insert secrets/free text via metadata; read audit history through request roles; fail to log actions; leaked audit target IDs; erasure leaves re-identifiable audit rows.
- **Controls:** Append-only audit with registered `(action, target_type)` pairs; metadata allow-list (`reason_code`, `scope`, `result_code`, `rate_limit_scope`, `privacy_notice_version`, `method`, `count`), scalar values ≤100 chars, JSON ≤2 KB; no free text, payees, notes, amounts, usernames, raw IPs, tokens, codes or request bodies; success events written in the change transaction; failed auth events best-effort without changing response; request roles cannot SELECT audit; only `eraser` may null `actor_id`/`target_id` during erasure; only `audit_maintenance` may delete rows older than 12 months; hashed network address only; break-glass read is logged (`PRD` TXN-9; `Arch` §7.5–7.6; `DB` §5.10; `ADR-013`).
- **Residual risk:** Owner/migration credential and DB superuser access can bypass application controls; failed-auth audit is best-effort and may be dropped under load; audit rows retain target UUIDs until erasure; 12-month retention may not satisfy a future legal hold/rule; audit does not alone provide non-repudiation against the controller.
- **Verification:** DB-02 (M0/M2); SEC-12 (M7); `run.js` audit allow-list/immutability/retention tests; integration/API assertion for each registered action (M2/M6); M7 break-glass/audit review.

### TM-22 CSV export formula injection / export overreach

- **Assets:** A1, A2, A6; exported files.
- **Actor:** Malicious signed-in user or attacker who can influence free-text fields; user opening export in a spreadsheet.
- **Attack path:** Cells starting `=`, `+`, `-`, `@`, tab, CR execute in spreadsheet; export leaks hashes/tokens or another user's data; export response cached or accessible cross-user.
- **Controls:** CSV cells neutralized for `=`, `+`, `-`, `@`, tab and CR; numeric columns remain numeric; export contains only owner's data and includes rate rows used; no password/session/token hashes; export returns `Content-Disposition: attachment` and `Cache-Control: no-store`; export rate-limited 3/user and 10/address per hour; audited `privacy.export`; owned-route isolation (`PRD` §14, §15; `Arch` §6.3, §7.3; `07` export notes; `Security` T11, SEC-09).
- **Residual risk:** Spreadsheet behaviour varies; user downloads copies outside the service (outside controller's control); export data scope must be verified against ROPA (drafts included? not explicitly stated — see `10` gaps).
- **Verification:** SEC-09, E2E-07 (M5/M7); API-08 headers; ISO-01 cross-user tests on export (M2/M5); M7 security review.

### TM-23 Malicious dependency, supply chain or CI secret leak

- **Assets:** A1–A6, A3.
- **Actor:** Compromised package registry/dependency; attacker with access to CI; leaked deploy credential.
- **Attack path:** Malicious npm dependency or build step steals secrets or injects code; CI holds production credentials/data; secret committed to repo; deploy credential abused.
- **Controls:** Lockfile, dependency and secret scanning (OSV-Scanner, gitleaks, Semgrep), strict TypeScript/ESLint, least-privilege CI with **deploy credential only** and **no production data access or ledger credentials**, operator console separate from CI, production login roles exactly one role, migration/owner credential separate and not used by running app (`Security` §2.2, §5; `Arch` §4; `DB` §4.1; `06` M0 lint/scanning/credential tasks).
- **Residual risk:** Upstream dependency compromise before scanning; CI misconfiguration; single-owner credential management; no CI exists yet (M0 gate). Security of secrets at rest outside DB/repo is not yet specified.
- **Verification:** CI gates (`Security` §8): lockfiles, secret scan, dependency scan, Semgrep every push; M7 security review of CI permissions and deploy credentials; secret-rotation test.

### TM-24 Rate-provider response handling or outage

- **Assets:** A1 (rate data used in reports), A7; potential leakage of user identifiers if integration changes.
- **Actor:** Compromised/malicious rate provider or network attacker; provider outage; misconfigured fetch.
- **Attack path:** Malformed or manipulated rates enter the system and corrupt estimates; posted amounts altered by rate changes; user identifiers sent to provider; outage blocks transactions or invents conversions.
- **Controls:** Frankfurter v2 behind replaceable interface; for LKR pairs use CBSL source where Frankfurter publishes it and record source on every rate; never silently substitute; manual rate wins for same user/pair/date; lookup only latest rate on or before date; stale saved rate labelled with date/source; missing rate shows currencies separately/flagged, never invents conversion; posted amounts authoritative; fetched rates validated and cannot edit posted amounts; requests include only currency pair and date, no user identifier; rate provider is not `app`/user data; provider access is server-side only; rates refreshed by worker and never update posted transactions (`PRD` §10; `Arch` §2, §3, §9.1; `ADR-008`; `Security` §2.3 follow-up).
- **Residual risk:** Provider response format/availability changes; untrusted data validation must be implemented; LKR CBSL availability; outbound request metadata (server IP, timing) is not user data but provider terms/transfer classification need legal confirmation (see doc 13). Rate fetching at startup may depend on sleeping host.
- **Verification:** M4 contract tests asserting LKR source, lookup policy and historical worked examples; M4/M7 unit tests for provider response validation/missing rate; M7 load/availability; rate-provider follow-up in `Security` §2.3 completed when integration is designed.

### TM-25 Privacy contact form abuse / free-text content

- **Assets:** A5, A7, A6.
- **Actor:** Anonymous internet user/bot; attacker submitting malicious content; user including sensitive data or others' data.
- **Attack path:** Spam/flood form; submit script/XSS payloads; probe for account existence; store special-category or third-party data; exfiltrate form data via unauthenticated read path or break-glass abuse.
- **Controls:** Public `POST /api/v1/privacy-requests`, same-origin `Origin`, rate-limited 5 per address per hour; `contact` 1–200 chars, `message` 1–4000 chars; immutable row in `privacy_requests` for 12 months; forced RLS with no policies; `app_auth` INSERT only; no API read/update/delete endpoint; `lifecycle_worker` select/purge after expiry; `eraser` no SELECT; audit `privacy.request.submit`; no account creation/requirement/revelation; errors generic (`07` privacy contact notes; `DB` §3.4, §5.12; `Arch` §4, §6.5, §7.3; `PRD` §13; `Security` API-07, SEC-15).
- **Residual risk:** The controller's read/respond path is not designed in the V0.2 docs (only break-glass or lifecycle worker access exists); no documented case management, handler or response record; messages may contain special-category/third-party data not requested; 12-month fixed retention continues even after resolution; distributed spam.
- **Verification:** API-07, SEC-15, E2E-10 (M5/M7); controlled-clock retention test; M7 legal/privacy review of request handling (see `11`).

### TM-26 Deletion request / cancellation abuse during grace

- **Assets:** A1, A7.
- **Actor:** Attacker with stolen password/session; malicious shared-device user; legitimate user.
- **Attack path:** Trigger deletion to lock out owner; cancel deletion to prevent erasure; exploit race between cancellation and worker scan; exploit recovery/trusted-device credentials to cancel; wait out grace without password.
- **Controls:** Deletion request requires current password, recent reauthentication (15 min), explicit `confirm: "DELETE MY ACCOUNT"`, clear warning; no idempotency key because success revokes session; in one transaction sets `deletion_requested_at`/`deletion_effective_at` (+30 days), revokes all sessions, trusted devices and recovery codes, writes `privacy.deletion.request`; during grace only successful **password** sign-in is allowed (not recovery code/trusted device — those credentials were revoked) and cancels deletion, clears fields, issues fresh session and recovery codes; suspended state returns 423; worker claims due rows `FOR UPDATE SKIP LOCKED`; `guard_user` rejects cancellation after effective time using `clock_timestamp()`; deletion cancellation rate-limited 3/user/hour; race tests (`PRD` §4, §13; `Arch` §7.3, §8.1; `DB` §5.9, §5.11; `API` profile state; `ADR-011`).
- **Residual risk:** An attacker who knows the password can cancel deletion or delete the account (password compromise dominates both); no out-of-band notice of deletion request; during grace all sessions/credentials are revoked, so a legitimate user who does not remember the password cannot cancel; a race error at scale needs API/worker tests; no explicit alert for deletion request.
- **Verification:** E2E-07, E2E-09 (M6/M7); concurrency checks 9–12 (already executed in SQL; must extend to API/worker); rate-limit test; audit review.

### TM-27 Special-category or third-party data in free text

- **Assets:** A1, A5; compliance with PDPA Schedule II/processing principles.
- **Actor:** Legitimate user; attacker causing others' data to be entered; controller for storing it.
- **Attack path:** User types health, biometric, political, religious or other special-category data, or another person's personal data, into payee/notes/tags/privacy message; controller processes it without a Schedule II basis.
- **Controls:** Interface warning not to enter other people's sensitive/special-category data; service stated not to be a password manager, document store or medical record; data minimisation and free-text warning (`PRD` §12, §13); erasure/export available; field length limits (`DB` §3.2); no special-category fields are requested.
- **Residual risk:** Cannot be prevented by design; user-entered content is personal data and may include third-party/special-category data; no automated detection or DLP; the controller could be liable; legal basis for incidental special-category data is not established. Owner/legal decision needed on wording, DPIA screening and handling (see `10`, `11`, `12`).
- **Verification:** Manual review of UI warning and onboarding copy (M3/M5); E2E-10; M7 legal/privacy review; test data uses synthetic data only (`Security` §6).

### TM-28 Privacy-rights, notice-version or DPMP operational gap

- **Assets:** A1, A5, A6; user trust and legal compliance.
- **Actor:** Controller/operator process gap; user exercising rights; regulator inquiry.
- **Attack path:** User cannot exercise a right because there is no contact/read path; notice changes without re-acceptance or version recording; rights response exceeds one month; no complaint/breach/DPMP records; processor agreement absent; Gazette status changes unnoticed.
- **Controls:** Versioned privacy notice published at signup and in settings, versions recorded on `users` (`privacy_notice_version`, `terms_version`, immutable); `GET /meta/legal`; self-service export; self-service deletion with durable erasure; public privacy contact form and address; response target one month, extension up to two further months under amended s.17; DPMP records, complaints channel, breach runbook, annual review, DPO assessment planned from M0 (`PRD` §13, §14; `Arch` §5 Privacy module; `DB` §3.1; `07` `/meta/legal`, `/privacy-requests`; `ADR-009`).
- **Residual risk:** As at 28 December 2026 Part II (rights) and Part VII (penalties) are not yet commenced (DPA sources, doc 13), but Part I/III commence 1 January 2027; the V0.2 docs do not define how an operator reads/responds to `privacy_requests`, how notice updates are re-accepted, or the complaint/breach register tooling; legal review of notice/agreements is still pending (M0/M7 gate 4). New Directive 7 annual-report and Directive 9 copy-to-Authority duties are not yet reflected in V0.2 docs.
- **Verification:** E2E-10, manual legal/privacy review (M7); DPMP records (`11`); processor/transfer docs (`13`); Gazette recheck before launch and at annual review.

## 4. Privacy/security risk decisions needed

1. Resolve the 35-day journal/job retention versus 30-day daily + 7-day PITR arithmetic (`TM-15`).
2. Define and test the break-glass procedure (who approves, MFA, time limit, logging, alert recipient, prohibition on editing financial rows) (`TM-13`).
3. Record the key-version and rotation procedure, including effect on existing recovery codes and CSRF tokens (`TM-12`).
4. Define the controller's privacy-request read/respond process and complaint register (`TM-25`, `TM-28`).
5. Select hosting/backup/WORM providers and complete the transfer/processor review before production data (`TM-14`, `TM-17`).
6. Decide how affected users are notified of a breach with no email/phone channel, consistent with final breach rules (`TM-28`; doc 11).
7. Confirm whether free-text warning and retention are adequate for incidental special-category/third-party data (`TM-27`).

*End of draft — 28 December 2026. This document does not constitute legal advice.*
