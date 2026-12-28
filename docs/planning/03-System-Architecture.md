# Seer — System Architecture

Hirushikanth Vidyanandan · V0.2 · 27 December 2026

V0.2 incorporates the second design review and the accepted API contract (`docs/planning/07-API-Contract.md`). Where it differs from V0.1, this version applies.

## 1. Recommendation

Build a **modular monolith**: one web app, one API and one PostgreSQL database. It suits a single developer and 1,000 users, and lets each transaction save atomically. Microservices would add work without helping. The second review's isolation and erasure requirements are handled by database roles, row-level security and one small worker process, not by splitting the application.

## 2. Overview

```mermaid
flowchart TB
    Web[React web app] --> API
    subgraph API[NestJS API]
        Identity[Identity and Recovery]
        Ledger[Ledger and Posting Engine]
        Budgeting
        Currency
        Reporting
        Lifecycle[Lifecycle]
        Audit
    end
    API -->|auth routes: app_auth| DB[(Primary PostgreSQL 16, Singapore)]
    API -->|authenticated routes: app_user + RLS| DB
    Worker[Lifecycle and rate worker] -->|lifecycle_worker| DB
    Worker -->|eraser role, one transaction| DB
    Worker -->|WORM write and read-back| Journal[(External erasure journal, Object Lock)]
    DB --> Backup[Daily encrypted backups and WAL/PITR, same region]
    Backup -. restore then reconcile .-> Journal
    Currency --> Rates[Frankfurter v2 / CBSL]
    API --> Logs[Redacted logs and alerts]
```

The browser talks only to the API on the same origin. Only the API, the worker and approved rate calls leave the hosting boundary. No user identifier goes to the rate provider.

## 3. Technology and hosting target

| Part | Choice | Reason |
|---|---|---|
| Frontend | React, Vite, TypeScript, Tailwind, TanStack Query | Same stack as Tally, so less to learn |
| Backend | NestJS, TypeScript | Clear module boundaries and guards |
| Data access | Prisma, with hand-written raw SQL for RLS context, triggers, locks and reports | Typed queries with control where needed |
| Database | PostgreSQL 16 | Transactions, RLS, roles, constraints and exact NUMERIC |
| Hosting target | Web/API in `sin1` or equivalent (for example Vercel Functions); PostgreSQL 16 in `ap-southeast-1` or equivalent (for example Neon); backup/PITR in the same region; Object Lock bucket for the journal in the same region | One data region; commercial-use terms; the owner intends to use free-tier hosting where it qualifies; sleeping free tier and cold starts are accepted under ADR-017 |
| Observability | Provider logs/metrics in the same region plus redacted error tracking | Alerts without collecting ledger content |

**Terms gate (M0):** the owner intends to use hosting that is available for free. Confirm current commercial-use terms, processor terms, region availability, backup retention, PITR window and prices for every provider before production data is loaded; if no free tier qualifies, record the compliant paid fallback. Sleeping free tiers are acceptable under ADR-017, with cold starts and infrequent jobs handled as described in section 9.6. Free tiers without PITR, without Object Lock retention or that forbid commercial use remain unacceptable. If a provider sends logs outside Singapore, list it as a subprocessor and update the data map and notice before use. Target region is a decision, not an assumption about a provider's current plan.

## 4. Database roles and tenant isolation

The schema in the database document defines five NOLOGIN roles. Production login roles are granted only the role they need, so the web app process that holds `app_user` cannot assume `eraser` or `lifecycle_worker`.

| Role | Used for | Scope |
|---|---|---|
| `app_auth` | Signup, sign-in, session resolution, security routes, credential operations, rate-limit counters and public privacy submissions | `BYPASSRLS`; owns `users` including deletion fields, sessions, trusted devices, recovery codes, device reset, auth rate limits, privacy-request inserts and built-in category seeding; no ledger, budget, rate, draft, idempotency or job writes |
| `app_user` | Every authenticated financial, reporting, settings and export route | RLS on every tenant table using `app.user_id`; column-level `users` SELECT/UPDATE hides `password_hash` and limits updates to reporting currency, time zone and preferences; read-only `sessions` only for validation |
| `lifecycle_worker` | Scheduled jobs, journal/state machine and retention purges | Service and retention tables including privacy-request purge; can lock a due `users` row and read its deletion fields, but cannot modify users; no ledger content beyond that |
| `eraser` | Only calls `erase_user_data(target)` for a JOURNALED job | Explicit child-first deletes; audit identity scrub; denied `privacy_requests`; no general app route |
| `audit_maintenance` | Deletes audit rows older than 12 months | Audit delete only |

**Why two request roles?** A pre-auth username lookup cannot be scoped by `app.user_id` because the user is not known yet. `app_auth` also owns credentials and session/security operations, so password hashes and identity-table writes never run under the financial role. It has no grant on any financial table. After a session is established, financial, reporting, settings and export work runs as `app_user`.

**Per-request pattern.** Every authenticated database transaction starts with:

```sql
BEGIN;
SET LOCAL ROLE app_user;
SET LOCAL app.user_id = 'the-session-user-uuid';
-- repositories run here; RLS filters on app.user_id
COMMIT;
```

**Mixed operations.** A route that needs both security and financial work validates the session under `app_auth` (looking up the SHA-256 of the session token and checking revocation and expiry), then performs the financial work under `app_user` with `app.user_id` set in that transaction; `app_user` may also read its own session row through RLS to revalidate. Security routes (sign-out, reauthentication, password change, recovery-code regeneration, session/device revocation and device-reset cancellation) run under `app_auth`.

A missing or malformed `app.user_id` yields no tenant rows. The application has a startup check that queries `current_setting('app.user_id', true)` before any repository work. Pool checkout resets the connection; `DISCARD ALL` is used on release where available. Prisma middleware must not accept a user ID from request JSON; only the verified session supplies it.

`app_auth` uses its own small connection pool. No application route may select `eraser`, and no route can invoke `erase_user_data`; the web app role has no EXECUTE grant.

## 5. Backend modules

| Module | Owns |
|---|---|
| Identity and Recovery | Users, sessions, CSRF token hashes, recovery codes, trusted devices, device reset requests, password change, sign-in delays and rate limits |
| Ledger | Accounts, categories, tags, transaction drafts, ledger accounts, corrections and the Posting Engine |
| Budgeting | Budgets, warning state and currency conversion for progress |
| Currency | Frankfurter v2 rate fetching (pinned to Central Bank of Sri Lanka rates for LKR where published), caching, manual rates and the rate lookup policy |
| Reporting | Read-only dashboard, reports, search, CSV and JSON export |
| Lifecycle | Profile export, deletion state, erasure jobs, retention purges (including expired privacy requests) and journal reconciliation |
| Privacy | Public privacy contact form and privacy request storage; notice versions |
| Audit | Append-only event log, allowed action/target registry and metadata-key policy |

There is no administrator or recovery-admin module. Only the Posting Engine writes posted transactions and postings. Only the Ledger module creates drafts; it converts one to a posted transaction through the Posting Engine.

## 6. Recording a transaction, corrections and contracts

### 6.1 Write path

1. The browser saves a draft with `POST /api/v1/transaction-drafts` and a required `Idempotency-Key`. The API resolves the session under `app_auth`, checks the key first under `app_user`, validates shape and size, stores the typed payload in `transaction_drafts`, and writes nothing to postings.
2. To post, the browser calls `POST /api/v1/transaction-drafts/:id/post` with an `Idempotency-Key`. Quick entry can instead call `POST /api/v1/transactions` with the same payload and an idempotency key, which posts immediately.
3. Inside one database transaction, the API resolves the session, sets the `app_user` role and user context, checks the key first, checks that the draft and every referenced account, category, tag and original transaction belong to the user, locks referenced accounts/categories/tags `FOR SHARE` in ID order, and rejects archived accounts/categories, bad dates, currency scale and linked refunds dated before the purchase.
4. It locks the original transaction `FOR UPDATE` (for refunds and reversals), inserts the transaction as DRAFT, inserts postings and tags, changes status to POSTED so the deferred checks and posting templates apply, removes the draft, writes the audit event and stores the idempotency result.
5. A repeated key with the same request hash replays the stored first status/body (with no body for 204 and `Idempotency-Replayed: true`). A different hash returns 409 Conflict. Expired keys are ignored and deleted before reuse; keys are kept 7 days and purged by the worker.

### 6.2 Corrections

`POST /api/v1/transactions/:id/correct` runs in one database transaction under `app_user`:

1. Insert the `corrections` row (foreign keys are deferred), with new IDs for the reversal and replacement and a lock on the original.
2. Insert both transactions as DRAFT with `correction_id` and `correction_role`, copy the original FX fields to the reversal, and insert postings. The reversal is the original postings negated; the replacement keeps the original type.
3. Post the reversal and then the replacement. The ordinary one-reversal index prevents a second reversal. At commit, the deferred constraint trigger checks that the correction, reversal and replacement agree, the original is a posted non-reversal, and the replacement has the original's type. Any mismatch rolls back all three rows.
4. Store the correction ID and both resulting transaction IDs in the idempotency response and audit event.

### 6.3 API conventions

- Base path is `/api/v1`; the web app and API share one origin through the host rewrite. No CORS. JSON is UTF-8; dates are `YYYY-MM-DD`; timestamps are UTC ISO 8601; IDs are UUID strings; exchange-rate IDs are numeric strings. Unknown request fields are rejected with 422; unknown response fields are ignored. Body limit is 32 KB. The full contract is `docs/planning/07-API-Contract.md`.
- Money is a string matching `^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$`: no leading `+`, whitespace, exponent or JavaScript number. The API parses it as a decimal, rejects more fractional digits than the currency allows, rejects zero/out-of-bound postings and never rounds an input amount. Rates use the same rule with at most 10 fractional digits. Results round half-up only when a converted display/report value is finished.
- Error body: `{"error":{"code":"...","message":"...","requestId":"...","fields":[...]}}`. Codes are stable; messages do not reveal usernames, password state, token state or database detail. 400 is malformed JSON, cursor or header; 401 is unauthenticated or invalid credentials; 403 is origin, CSRF or reauthentication failure; 404 is also used when an owned ID does not exist; 409 is conflict (including idempotency hash mismatch); 413/415 are body too large/not JSON; 422 is validation or business rule; 423 is a suspended profile; 429 includes `Retry-After` in seconds; 500/503 are server error/temporarily unavailable. Trigger failures map from stable SQLSTATEs `SE001`–`SE136` plus named constraints, never from database message text.
- Every response carries `X-Request-Id` (repeated in error bodies), and private-data responses carry `Cache-Control: no-store`. Session-changing and auth responses that set cookies send `Set-Cookie`; rate-limit responses send `Retry-After`; idempotent replays send `Idempotency-Replayed: true`; export responses send `Content-Disposition`.
- Every unsafe method, including public, auth and device requests, requires `Origin` equal to the configured app origin. Authenticated unsafe requests also require `X-CSRF-Token` matching the session's derived CSRF token. Requests with missing or foreign origins are rejected with 403 before the controller. Pre-auth credential requests require `Origin` because they have no CSRF token.
- The 28 starred endpoints in `docs/planning/07-API-Contract.md` **require** `Idempotency-Key` (16–128 URL-safe characters): accounts, categories, tags, budgets, manual rates, transactions, corrections, reversals, drafts and their deletes and action routes. Scope is the server-owned operation name, for example `transactions.create`, `transaction_drafts.post`, `transactions.correct`, `accounts.create`. The server checks the key **first** under `app_user`: same request hash (method, path and canonical body) replays the stored status/body (no body for 204); different hash returns 409. Expired keys are ignored and deleted before reuse. Otherwise the key row is inserted as the last statement of the business transaction. If the insert conflicts, the business transaction rolls back, then a read fetches the first row: same hash returns its status/body; different hash returns 409. Any failed transaction re-checks the key once before returning its error, since a concurrent duplicate may have won. Profile deletion is not keyed because success revokes the session; public, auth and security-credential endpoints take no key so secrets are not stored in replayable responses.
- Lists of transactions and drafts use cursor pagination (`limit` 1–100, default 50, opaque cursor, `nextCursor: null` at the end); other lists are returned whole.
- Rate-limit responses are 429 with `Retry-After`; limits are in section 7.3.

### 6.4 History search contract

`GET /api/v1/transactions` accepts:

| Parameter | Contract |
|---|---|
| `from`, `to` | Inclusive effective-date range, `YYYY-MM-DD`; `from <= to`; no future end date |
| `type` | One of the transaction types |
| `accountId`, `categoryId`, `tagId` | Owned UUID; category includes its subcategories; tag matches any tag |
| `currency` | ISO 4217 code; required with an amount range |
| `minAmount`, `maxAmount` | Decimal strings; both are compared with absolute account-posting amounts in `currency`; a transaction matches if any account posting matches |
| `q` | Trimmed NFC, at most 120 characters; literal case-insensitive search over payee, notes, category names and tag names, with `%`, `_` and backslash escaped; no user-supplied tsquery/wildcard |
| `limit` | 1–100, default 50 |
| `cursor` | Opaque base64url cursor for `(effective_date DESC, posted_at DESC, id DESC)` |

Filters combine with AND; `q` terms combine with OR across the four text fields. Results contain only the signed-in user's posted transactions. Invalid cursors or bounds return 400/422. Offset pagination is not used. The same validation is shared by the UI, API and export queries.

### 6.5 Database enforcement behind the API

- Composite ownership foreign keys on accounts, categories, tags, transaction tags, postings, original transactions, corrections and budgets; ledger accounts cannot reference another user's category.
- RLS policies on every tenant table, with `app_user` unable to read or write another user's row even if a repository misses a filter. `app_auth` has no financial-table grant.
- Triggers for per-currency balance, full sign templates, one live opening balance per account, immutable posted rows, reversal mirroring, one posted reversal, correction-pair integrity, per-category refund caps, linked-refund date order, archived accounts/categories, category cycles/kinds, built-in category immutability, numeric scale, date bounds, audit allow-list and erasure state transitions. Every trigger exception uses a unique stable SQLSTATE in `SE001`–`SE136`.
- Deferred constraint trigger for corrections and deferred correction foreign keys; original transactions are locked `FOR UPDATE` during refund/reversal/correction, and referenced accounts/categories/tags are locked `FOR SHARE` in ID order during posting so archives cannot race a post.
- Unique partial indexes for one posted reversal per transaction, one pending device reset per user, one correction per reversal/replacement, one ledger account per account, one category ledger per category and currency, one manual rate per user/pair/date and one fetched rate per pair/date/source, and one `system_key` per user; and a unique `NULLS NOT DISTINCT` index for one budget per user, month and category (NULL category is the overall budget).
- The schema seeds the 10 supported currencies once in the reference table. Sign-up copies the 15 built-in categories to the new user through `seed_builtin_categories(user_id)`, which is `SECURITY DEFINER`, atomic, idempotent and executable only by `app_auth`.
- Idempotency is unique per `(user_id, scope, key)`, expires after 7 days, allows a null stored body only for 204, and is checked before work. `transactions` has no idempotency columns.
- `privacy_requests` has forced RLS with no policies: `app_auth` can insert, `lifecycle_worker` can select and purge after 12 months, and `app_user` and `eraser` have no access.
- Erasure runs only through the `eraser` function and only for a JOURNALED erasure job.

## 7. Security

### 7.1 Passwords, usernames and tokens

- **Usernames:** NFC, then the ASCII pattern in AUTH-1; unique on lower-case; immutable. Store the display case but compare case-insensitively. Never log or audit the attempted username value; rate-limit keys use an HMAC of the normalized lower-case username.
- **Passwords:** NFC before checking 15–64 Unicode code points, never trim, no composition rules, no silent truncation. Whenever a password is set (sign-up, recovery reset, device-reset completion or password change), reject with 422 `VALIDATION_FAILED` on the password field if the normalized password case-insensitively contains the username or equals an entry in a small built-in list of obvious common passwords maintained in the API code; never echo or log the value. This is a limited built-in check, not a downloaded or large blocklist. Argon2id PHC string (memory 64 MiB, iterations 3, parallelism 1 first benchmark; increase only after measuring on the instance). A process semaphore of 2 permits concurrent hashes; a request that cannot acquire a permit within 100 ms is rejected with 429 and `Retry-After: 1`. The benchmark result and chosen parameters are recorded in the security notes.
- **Session token:** 32 random bytes, base64url; only its SHA-256 hash is stored. Cookie: `__Host-seer_session; Path=/; Secure; HttpOnly; SameSite=Lax`, with no `Domain`. Sign-in creates a new session; on reauthentication and password change the token and CSRF hashes are rotated **in place** on the same session row, keeping `created_at` so a session created before a device-reset request can still cancel that request. Recovery completion creates no session; the user signs in afterwards. Idle expiry 7 days; absolute 30 days. Session resolution looks up the hash through `app_auth` before financial work runs as `app_user`. `app_user` has read-only `sessions` access for validation.
- **CSRF token:** derived per session as `HMAC-SHA-256(serverKey, sessionToken)`; only the SHA-256 of that value is stored in `sessions.csrf_token_hash`. `GET /api/v1/session` returns the derived token to the same-origin app (it can re-derive it because it holds the session token from the cookie). The browser sends it in `X-CSRF-Token`; unsafe requests with a session require a constant-time match. Pre-auth signup/login/recovery/device requests have no CSRF token, so they require a valid same-origin `Origin`; no state-changing request is accepted without Origin.
- **Trusted-device token:** 32 random bytes, hash only, 90 days unused; not accepted as a session or for ordinary API access. Recovery-code hashes are peppered HMAC-SHA-256. Network addresses and usernames in rate-limit/try tables are keyed HMAC-SHA-256 values, never raw.
- **No secrets in logs.** Tokens, passwords, codes, Authorization headers, cookies, CSRF tokens, raw request bodies and ledger values are redacted before logging. Error tracking must not capture request bodies.

### 7.2 Browser policy

Response headers on HTML and API responses:

- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self'; manifest-src 'self'`
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`.

No inline scripts/styles, `eval`, third-party fonts or analytics are on the app origin. Vite builds static assets served by the web host; API responses use `Cache-Control: no-store` where they contain private data. The CSP is tested with a report-only pass first and must not be weakened to make a framework warning disappear.

### 7.3 Rate-limit matrix

Keys are HMACs; counters live in `auth_rate_limits` (reached only through `app_auth`) and the sign-in bucket (`sign_in_attempt_buckets`) with atomic updates. Recovery-code failures are recorded in `recovery_code_attempts` with keyed username and address hashes; only the per-address counter blocks recovery, never the username (D2). A blocked request does not increment the counter. `Retry-After` is the remaining wait in seconds. Limits are per production client IP after trusted-proxy normalization; only trusted proxy hops are accepted.

| Scope | Limit | Window / block |
|---|---|---|
| Sign-up | 5 per address, 20 per address per day | Hour/day; 1-hour block |
| Sign-in | Shared `(username, address)` progressive delay after 5 failures; 30 per address per minute, 300 per address per hour | 30-minute failure reset; 1-hour block for address limits |
| Sign-in hash work | 2 concurrent Argon2id hashes per instance; 100 ms permit wait | 429 with Retry-After (per instance, not global; see ADR-017) |
| Reauthentication / change password / regenerate recovery codes | 5 per session per 15 minutes; 20 per address per hour | 1-hour block |
| Recovery-code entry | 30 failed per address | Rolling 24 hours; 1-hour block |
| Device reset request or completion | 5 per device and 20 per address | Rolling hour; 1-hour block on repeated failures |
| Data export | 3 per user, 10 per address | Hour |
| Deletion request or cancellation | 3 per user | Hour |
| Manual-rate writes | 60 per user | Hour |
| Privacy contact form | 5 per address | Hour |
| Authenticated reads / writes | 300 reads and 60 financial writes per user | Minute; burst allowance 10, 429 with Retry-After |

Signup enumeration remains the accepted exception. Every other auth response, timing path and 429 is shared by known and unknown usernames.

### 7.4 Authentication residual risks

- **Trusted-device takeover.** A stolen or shared remembered device can complete a password reset after 48 hours if the owner does not sign in. The 48-hour wait, in-app banner, cancellation by password sign-in/recovery code/pre-existing reauthenticated session, device request limits, hashed token and lack of admin recovery are the controls. There is no out-of-band warning channel, so the banner helps only while the owner has an active session.
- **Lost all credentials.** Permanent loss of access is possible; stated at signup. There is no support override to social-engineer.
- **Username enumeration at signup.** Accepted and rate-limited; every other path is non-enumerating.
- **Recovery-code guessing without a per-username block.** No username can be locked by a stranger's failures (D2). Guessing is bounded by the 30-per-address limit in 24 hours, dummy verification for unknown usernames and 128-bit single-use codes; attempt data is retained for 30 days for detection, and a distributed attack from many addresses is resisted by code entropy rather than a username counter.
- **Browser compromise.** XSS or a malicious extension can act as the user; strict CSP, no third-party scripts, HttpOnly cookies and short idle/absolute expiry limit exposure. CSRF controls defend against cross-site requests, not same-origin script.
- **Argon2id resource use.** The hash cap, request limits and 429s prevent memory exhaustion at the cost of rejecting some legitimate parallel logins.

### 7.5 Authorisation, privacy and operator access

- The API checks session, role-specific routes and ownership; RLS is a second independent boundary. Automated tests must try another user's account, transaction, category, tag, budget, manual rate, session, draft and correction under `app_user`.
- `app_user` cannot SELECT audit events, erasure jobs, job runs, authentication-rate tables or `privacy_requests`, and cannot update sessions, credentials, trusted devices, recovery codes or device-reset rows. It can only INSERT its own audit actor. Audit history is for the operator's audited break-glass view. `privacy_requests` is additionally denied to `eraser`; only `app_auth` inserts and `lifecycle_worker` reads and purges.
- The product owner has no in-app access to user data. Break-glass production access needs MFA, is time-limited, logged as `ops.break_glass.access`, and excludes editing financial rows. The migration/owner connection is not used by the running app.
- Privacy notice, retention jobs, export, deletion journal and restore reconciliation are delivered as planned (ADR-009 and ADR-012). Monitoring data is redacted and short-lived.

### 7.6 Audit coverage and metadata

**Coverage matrix.** Success audit events are written in the same transaction as the change; a failed audit insert rolls the change back. Failed sign-in/recovery/reauth and delayed sign-in events are written best-effort without changing the response. Each row has actor where known, target type/id where known, outcome (`SUCCESS`, `FAILURE`, `DENIED`), request ID, hashed network address and time.

| Area | Registered actions |
|---|---|
| Identity | `auth.signup`, `auth.signin.success`, `auth.signin.failure`, `auth.signin.delayed`, `auth.signout`, `auth.password.change`, `auth.password.reauth.failure`, `auth.recovery_code.use`, `auth.recovery_code.regenerate`, `auth.recovery_code.failure` |
| Devices and sessions | `auth.trusted_device.create`, `auth.trusted_device.revoke`, `auth.device_reset.request`, `auth.device_reset.cancel`, `auth.device_reset.complete`, `auth.device_reset.expire`, `auth.session.revoke`, `auth.session.expire` |
| Ledger setup and tags | `ledger.account.create/update/archive/delete`, `ledger.category.create/update/archive/delete`, `ledger.tag.create/update/archive/delete` |
| Money | `ledger.transaction.post`, `ledger.transaction.correct`, `ledger.transaction.refund`, `ledger.draft.create/update/delete/post`, `budget.create/update/delete`, `rate.manual.create/delete` |
| Privacy | `privacy.export`, `privacy.deletion.request`, `privacy.deletion.cancel`, `privacy.erasure.complete`, `privacy.request.submit` |
| Operations | `ops.break_glass.access`, `ops.job.failure`, `ops.backup.restore` |

**Metadata allow-list.** `audit_metadata_keys` permits only `reason_code`, `scope`, `result_code`, `rate_limit_scope`, `privacy_notice_version`, `method` and `count`. The database trigger requires a JSON object, refuses unknown keys, nested objects/arrays and strings over 100 characters; `audit_events` has a composite foreign key to `audit_event_types(action, target_type)`, so an unregistered action/target pair fails. Free text, payee, notes, amounts, usernames, raw IPs, tokens, codes and request bodies never enter metadata. The target ID is enough to identify the row; access to it remains break-glass only.

## 8. Lifecycle and the durable erasure protocol

### 8.1 Deletion request and grace period

1. `POST /api/v1/profile/deletion` requires recent reauthentication, the current password and an explicit warning; it takes no `Idempotency-Key` because success revokes the caller's session. In one transaction under `app_auth` it sets `users.deletion_requested_at = now()` and `deletion_effective_at = now() + 30 days`, revokes every session, trusted device and recovery code, and writes `privacy.deletion.request`.
2. While deletion fields are set and the effective time is in the future, the only state-changing auth action allowed is password sign-in to cancel. A successful password sign-in from an active account within grace cancels deletion, clears both fields, issues a fresh session and a fresh recovery-code set, and writes `privacy.deletion.cancel`. Other sessions stay signed out. A suspended profile receives 423 from all financial routes.
3. No erasure job exists during the grace period. Cancellation is therefore a simple atomic update of the user, with no stale job to race. Sign-in with a recovery code or trusted device cannot cancel because those credentials were revoked at request time.
4. The hourly lifecycle job claims users whose `deletion_effective_at <= clock_timestamp()` and whose fields are still set with `SELECT ... FOR UPDATE SKIP LOCKED`. `lifecycle_worker` has only column-level UPDATE on the two deletion fields, which permits row locking; `guard_user` rejects any worker UPDATE to `users`. After locking, the worker inserts one `erasure_jobs` row in `JOURNAL_PENDING` (primary key on user ID makes retries idempotent). A cancellation that arrives concurrently either commits first (clearing the fields, so the worker skips the row) or loses the row lock and then fails `guard_user`'s current-clock check because the effective time has passed. Only one of "job created" and "deletion cancelled" can commit.

### 8.2 Journal, erase, acknowledge

1. **Journal write.** The worker claims a `JOURNAL_PENDING` job with `FOR UPDATE SKIP LOCKED`, creates a deterministic object key `erasure/<user_id>.json` in the Singapore WORM bucket (Object Lock retention 35 days) containing `{userId, erasedAt, version}` and writes it with conditional create. If the object already exists with the same version, it is a retry and is accepted. The bucket returns a durable version/receipt. The worker marks the job `JOURNALED` with `journal_written_at` and `journal_version` only after that receipt. A failed write leaves the job pending with `last_error` and an incremented attempt count.
2. **Database erase.** A separate worker connection assumes `eraser` and calls `erase_user_data(user_id)` in one transaction. The function first locks the erasure job and refuses unless its state is `JOURNALED`. It nulls the audit actor/target for that user, deletes every guarded child explicitly in foreign-key order (so no cascade runs outside the eraser identity), deletes the user, marks the job `DB_ERASED` with `erased_at`, and commits. If the function fails, both the data deletion and the state change roll back; the job stays `JOURNALED` and is retried.
3. **Acknowledge.** An independent reconciler reads the WORM object back, verifies the key, version and payload against the job and only then moves the job to `COMPLETE` with `journal_acked_at`. Read-back failure leaves `DB_ERASED`, alerts and retries. A profile is not eligible for job/log cleanup until acknowledgement.
4. **Retry and cleanup.** Retries use capped exponential backoff; `attempts` and `last_error` are visible to monitoring. A job that stays `JOURNAL_PENDING` or `JOURNALED` for more than one hour, or `DB_ERASED` without acknowledgement for six hours, alerts. Completed jobs and the external object are purged 35 days after acknowledgement, when the longest backup lifetime (30 days) plus the PITR window (7 days) can no longer contain the profile. The job trigger permits this delete only to `lifecycle_worker`.

### 8.3 Restore reconciliation

A restore, including point-in-time recovery, runs in an isolated environment and is blocked from serving traffic until reconciliation finishes:

1. Restore the database and read the external journal, which is outside the backup boundary and therefore survives the restore.
2. For every journal entry, find the user. If the user is already absent and the job is complete, record it. Otherwise recreate a missing `erasure_jobs` row through the normal pending/journaled states using the existing journal version, then run `erase_user_data` under `eraser` and finish acknowledgement.
3. Verify that no journaled user can sign in or has any residual ledger, draft, session, device or audit identity. Mark the restore `ops.backup.restore` and let traffic through only after a zero-residual check.
4. Run this drill at M0 and before release. The local SQL suite proves the state machine and role checks only; it does not prove the external WORM integration or backup service.

## 9. Operations

### 9.1 Jobs, locks and schedules

| Job | Schedule | Concurrency / lock | Purpose |
|---|---|---|---|
| Rate fetch and backfill | Daily plus startup gap fill | Transaction advisory lock per `provider:pair`; no overlapping run | Fetch and insert missing rates; never update posted transactions |
| Session/device/reset expiry | Hourly | Row claims; unique pending-reset index | Revoke/expire idle sessions and devices; expire pending device resets |
| Retention purges | Daily | Advisory lock per table batch; bounded batches | Attempts, buckets, rate limits, idempotency, drafts, expired sessions/devices, expired privacy requests (12 months) |
| Audit retention | Daily | `audit_maintenance` role with advisory lock | Delete audit rows older than 12 months only |
| Deletion scan | Hourly | `FOR UPDATE SKIP LOCKED` on due users; one job row per user | Insert `JOURNAL_PENDING` erasure jobs after grace |
| Erasure journal | Every 5 minutes | `FOR UPDATE SKIP LOCKED`; idempotent object PUT | Advance pending jobs to JOURNALED |
| Database erase | Every 5 minutes | Separate `eraser` connection, one transaction per job | Erase a JOURNALED job and mark DB_ERASED |
| Journal acknowledgement | Every 15 minutes | Read-back reconciler, `FOR UPDATE SKIP LOCKED` | Verify WORM receipt and mark COMPLETE |
| Backup verification | Daily | Provider + restore job | Verify PITR and daily copy; log restore drill outcomes |

**Locking rules.** Every job has a fixed `job_name` and a deterministic `run_key` (UTC hour or date) in `job_runs`. A worker first takes `pg_try_advisory_xact_lock(hashtext('seer:job:' || job_name))` for singleton jobs; if it cannot, it exits without marking a run. For durable work it also uses `FOR UPDATE SKIP LOCKED` on rows, so two workers never process the same erasure. `job_runs` records heartbeat and status; a run whose heartbeat is older than 15 minutes may be marked FAILED by the next worker, but correctness comes from row locks and idempotent external keys, not from the audit row. On failure, write `ops.job.failure` with job name/result code only and alert.


### 9.2 Database connections

At MVP scale, one API process uses direct PostgreSQL connections; a transaction pooler such as PgBouncer is not required and is not introduced until load data shows a need. Prisma pools: app-user pool max 10, auth pool max 4, worker pool max 2. Each connection sets `statement_timeout = 5s` for web requests, `lock_timeout = 1s`, and `idle_in_transaction_session_timeout = 10s`. A job may use 30s for maintenance statements. `SET LOCAL ROLE` and `SET LOCAL app.user_id` are issued inside the same transaction that does the work; a pooled connection never retains a previous tenant's context. If a pooler is added later, it must support transaction-scoped settings and prepared-statement handling; that change needs a new test and ADR review.

### 9.3 Backups and recovery

- Encrypted daily copies kept 30 days plus continuous WAL/PITR with a 7-day window, RPO at most 15 minutes, RTO at most 4 hours including reconciliation. The backup account has a separate credential from the app and cannot delete WORM objects.
- The erasure journal is stored in an Object Lock bucket with 35-day retention, outside database backups. It contains only opaque user ID, version and time.
- Restores are drilled at M0 and before release using section 8.3; the drill records the journal count, re-erased count, zero-residual result and elapsed time. A restore cannot be promoted without reconciliation.

### 9.4 Monitoring, alerts and privacy

Metrics and logs contain request ID, route pattern, status code, latency, job name, count and outcome. They never contain ledger amounts, payees, notes, usernames, raw IPs, tokens, cookies or request bodies. Network addresses exist only as keyed hashes in the rate-limit tables. Raw access logs, if the provider produces them, are reduced to route/status/latency and deleted within 7 days; aggregate metrics are kept no longer than 90 days. Error tracking is configured to scrub query strings, headers and bodies.

Alerts and first response:

| Alert | First response |
|---|---|
| Backup or PITR failure, missed daily copy | Follow backup runbook; use last verified PITR; check before serving restored traffic |
| Erasure job pending/journaled > 1 hour, DB_ERASED > 6 hours, or retry spike | Follow erasure runbook; inspect `last_error`, WORM bucket status and worker role; do not manually delete a job |
| Two consecutive job failures | Check advisory-lock holder, DB connection limits and provider status; rerun after cause is clear |
| 5xx > 1% for 5 minutes or p95 > 2 seconds | Page; inspect deploy and database saturation; roll back the last app deploy if correlated |
| Auth failures or 429 spikes | Check rate-limit scope and provider traffic; confirm no enumeration path in responses |
| Break-glass access | Notify controller; review action, target and duration; confirm audit event |

Runbooks cover: backup restore plus erasure reconciliation; stuck erasure job; lost worker/role credential; database connection saturation; session/token incident (revoke sessions, rotate signing/pepper secrets, force password change); and breach notification to the Authority under section 23 with the in-app notice route.

### 9.5 Hosting and terms

Production data is targeted at Singapore for compute, database, backups, WORM journal and logs. The owner intends to use hosting that is available for free. A free tier is acceptable if it permits commercial use, places compute, PostgreSQL 16, backup/PITR, the WORM journal bucket and logs in the agreed region, and supports the retention and recovery requirements; sleeping and cold starts are accepted under ADR-017. Free tiers that delete data, forbid commercial use or lack the required region, backup/PITR or Object Lock retention are rejected at M0; if no free tier qualifies, a compliant paid option is chosen before production data is loaded. Record each processor, region, data categories, retention, accepted limits and transfer agreement before production data is loaded. Operator access from outside Singapore is break-glass only and logged. If a provider changes region or terms, re-run the data-protection review before continuing.

### 9.6 Sleeping hosts and infrequent jobs

Under ADR-017, schedules are targets, not correctness guarantees. On a sleeping free tier jobs run when the instance wakes or the provider's daily scheduler fires; missed runs are retried under their deterministic `run_key` and alerts use the provider's expected cadence. Session, device, reset-request, draft and idempotency expiry is checked lazily on read and write, so stale rows are never acted on before purge. With daily scheduling the erasure job may perform journal write, database erase and acknowledgement in one run in that order, idempotently. Cold starts are handled with generous client timeouts and same-key retries. No public endpoint triggers a worker job.

## 10. Trade-offs and later changes

- Balances are summed from postings. This is simple and correct; add cached balances only if reports become slow.
- Jobs run in a separate worker process in the same codebase. Move to a dedicated worker pool or queue only when running many instances; row locks and idempotent keys keep the current design safe for more than one worker.
- Rate limits, sign-in delay and recovery state live in PostgreSQL for the single-instance MVP; move to a shared limiter such as Redis if the API scales out.
- `app_auth` is a deliberate RLS exception for pre-authentication lookup. Keep its grants identity-only; do not add financial tables to it.
- Administrator-assisted recovery and user TOTP/passkeys are deliberately out of the MVP; adding them requires a new ADR, a contact channel and a threat-model update.
- Clearing balances are shown as exchange difference instead of realised gain/loss categories; add proper FX gain/loss reports later.
- No email or phone channel means warnings are in-app only; adding one changes the privacy inventory, recovery design and rate-limit matrix.
- Sleeping free-tier hosting is accepted (ADR-017) at the cost of cold-start latency and late jobs; clients retry keyed writes and the application checks expiry lazily. Moving to always-on paid hosting needs no code change.
- Privacy requests are stored in one immutable table with forced RLS and purged after 12 months instead of an external form or mailbox; this keeps retention and the audit event inside the database.
