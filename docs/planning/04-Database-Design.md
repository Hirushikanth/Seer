# Seer — Database Design

Hirushikanth Vidyanandan · V0.2 · 27 December 2026

V0.2 replaces V0.1. It is written from the corrected DDL in Appendix A and from actual test runs, not from intended behaviour. The validation status is part of the design:

- `../../schema/tests/run.js` loads the DDL in Appendix A and runs **187 assertions**. On **PGlite 0.6.4 (PostgreSQL 19.0 WASM)** it passes **187/187** (75 accepted flows, 112 expected rejections), saved in `../../schema/tests/test-output.txt`.
- On **PostgreSQL 16.16** (official `postgres:16` Docker image, Linux aarch64), the same `run.js` with `DATABASE_URL` set passes **187/187**, saved in `../../schema/tests/test-output-pg16.txt`.
- The multi-session suite `../../schema/tests/concurrency.js` passes **16/16** on **PostgreSQL 16.16**, saved in `../../schema/tests/test-output-pg16-concurrency.txt`.
- The PostgreSQL 16 runs were executed locally on 27 December 2026, not in CI (there is no git repository or CI pipeline yet). A pinned `postgres:16` CI job that loads the schema and runs both suites on every change is still a release gate (section 7 and `docs/planning/06-Implementation-Plan.md`). Neither suite covers application behaviour, the WORM bucket, backups or restore.
- The schema is plain DDL with no PostgreSQL 17+-only syntax; it has now loaded and run on PostgreSQL 16.16 itself.

## 1. Conventions

**Target.** PostgreSQL 16 in production and CI. Local PGlite gives fast feedback only.

**Identifiers and ownership.** Primary keys are UUIDs (`gen_random_uuid()`) except `postings`, `exchange_rates`, `audit_events`, `recovery_codes` and `recovery_code_attempts`, which use `bigint GENERATED ALWAYS AS IDENTITY` as an insertion-order key, and tables with natural or composite keys (`currencies`, `sign_in_attempt_buckets`, `transaction_tags`, `idempotency_keys`, `audit_metadata_keys`, `audit_event_types`, `auth_rate_limits`, `erasure_jobs`, `job_runs`). Every owned table carries a non-null `user_id` except `exchange_rates`, where NULL marks a global fetched rate, `users`, which uses `id`, and `privacy_requests`, which is not user-owned; `audit_events` has nullable `actor_id` and `target_id` that erasure nulls. Tables referenced by composite ownership foreign keys also have a unique `(user_id, id)` key (`accounts`, `categories`, `tags`, `ledger_accounts`, `transactions`, `transaction_drafts`, `sessions`, `trusted_devices`, `corrections`).

**Money and rates.** Money and rates use **unconstrained `numeric`**, with no type modifier such as `numeric(19,4)`. A type modifier would round an input before any check could see it. Checks are applied to the stored value:

| Value | Bound and scale |
|---|---|
| Posting amount | non-zero; `abs(amount) < 1,000,000,000,000,000`; stored scale at most 18; trigger rejects `amount <> round(amount, currencies.decimal_places)` |
| Budget limit | positive; `abs(limit_amount) < 1,000,000,000,000,000`; stored scale at most 18; trigger rejects more decimal places than the budget currency allows |
| Account withdrawal fee | non-negative; `abs < 1,000,000,000,000,000`; trigger rejects more decimal places than the account currency allows |
| Credit limit (card only, optional) | when present, positive; `abs < 1,000,000,000,000,000`; trigger rejects more decimal places than the account currency allows |
| FX rate and stored transfer rate | positive; `< 1,000,000,000,000,000`; stored scale at most 10 |
| Exchange-rate table value | positive; `< 1,000,000,000,000,000`; stored scale at most 10 |

Excess decimal places are rejected, never rounded. API and browser input is a decimal string; JavaScript numbers are never the transport. The API parses with a decimal library. The database also keeps the stored scale, so `1.5000` for a 2-decimal currency is rejected even though its value equals `1.50`.

**Currencies.** ISO 4217 uppercase `char(3)` codes referencing `currencies(code)`. `currencies.decimal_places` is 0–4. The schema seeds the 10 supported codes: LKR, USD, EUR, GBP, INR, AUD, JPY, SGD, AED and CAD; JPY has 0 decimals and the other nine have 2. Adding a currency requires a migration and metadata update. Currency codes must exist before accounts, ledger accounts, postings, budgets or rates can reference them.

**Time.** `timestamptz` timestamps are UTC; `effective_date`, `rate_date` and `month` are `date`. Effective dates are between 1 January 2000 and "today" in the user's `time_zone`. `month` is the first day of a month. Session expiry, device expiry, grace periods and reset windows are `timestamptz`.

**Balances are never stored.** They are sums of posted postings. `transactions` and `postings` are immutable once posted; erasure is the only normal delete path for posted rows and runs under `eraser`.

**Idempotency is never stored on `transactions`.** It lives only in `idempotency_keys`, keyed by `(user_id, scope, key)` with a 7-day expiry. A 204 result stores a NULL `response_body`; every other stored result requires a JSON object. The server checks the key before doing work, and `app_user` has DELETE to remove an expired key before reuse.

**Roles and isolation.** Five `NOLOGIN` roles (`app_user`, `app_auth`, `lifecycle_worker`, `eraser`, `audit_maintenance`) with row-level security on every tenant table. Details are in section 4.

## 2. Core relationships

```mermaid
erDiagram
    USERS ||--o{ ACCOUNTS : owns
    USERS ||--o{ CATEGORIES : owns
    USERS ||--o{ TAGS : owns
    USERS ||--o{ TRANSACTIONS : records
    USERS ||--o{ TRANSACTION_DRAFTS : saves
    USERS ||--o{ BUDGETS : sets
    USERS ||--o{ RECOVERY_CODES : holds
    USERS ||--o{ TRUSTED_DEVICES : remembers
    USERS ||--o{ SESSIONS : has
    USERS ||--o{ DEVICE_RESET_REQUESTS : requests
    USERS ||--o{ EXCHANGE_RATES : "manual rates only"
    USERS ||--o{ IDEMPOTENCY_KEYS : scopes
    USERS ||--o| ERASURE_JOBS : "journaled state, no FK"
    ACCOUNTS ||--|| LEDGER_ACCOUNTS : "one per account"
    CATEGORIES ||--o{ LEDGER_ACCOUNTS : "one per pair and currency"
    CATEGORIES ||--o{ BUDGETS : limits
    CATEGORIES ||--o{ CATEGORIES : parent
    TRANSACTIONS ||--|{ POSTINGS : "two or more"
    TRANSACTIONS ||--o{ TRANSACTION_TAGS : tagged
    TAGS ||--o{ TRANSACTION_TAGS : labels
    LEDGER_ACCOUNTS ||--o{ POSTINGS : receives
    TRANSACTIONS |o--o{ TRANSACTIONS : "refund or reversal original"
    CORRECTIONS ||--|| TRANSACTIONS : original
    CORRECTIONS ||--|| TRANSACTIONS : reversal
    CORRECTIONS ||--|| TRANSACTIONS : replacement
    TRUSTED_DEVICES ||--o{ DEVICE_RESET_REQUESTS : requests
    SESSIONS ||--o{ DEVICE_RESET_REQUESTS : "cancels"
```

## 3. Tables

### 3.1 Reference, identity and sessions

| Table | Columns and key rules |
|---|---|
| `currencies` | `code char(3)` PK matching `^[A-Z]{3}$`; `decimal_places smallint` 0–4. Seeded with LKR, USD, EUR, GBP, INR, AUD, JPY, SGD, AED, CAD (JPY 0, others 2). No RLS; readable by request roles; inserted only by migrations |
| `users` | `id`, `username`, `password_hash`, `reporting_currency`, `time_zone` (default `UTC`), `preferences` (JSON object, at most 8 KB), `adult_attested_at`, `terms_version`, `privacy_notice_version`, `created_at`, `deletion_requested_at`, `deletion_effective_at`. Username matches `^[A-Za-z][A-Za-z0-9_-]{2,31}$`, is not a reserved word and is unique on `lower(username)`. Deletion fields are both NULL or both set, with `deletion_effective_at = deletion_requested_at + 30 days`. Username, attestation time and both version strings are immutable. `app_auth` owns credential and deletion-field writes; `app_user` has column-level SELECT that excludes `password_hash` and UPDATE only for `reporting_currency`, `time_zone` and `preferences`. No email, phone, real-name, role or TOTP column |
| `sign_in_attempt_buckets` | `username_hash`, `address_hash` (composite PK), `failed_logins >= 0`, `last_failed_at`, `next_allowed_at`. One shared source-bound delay state for known and unknown usernames. Index on `last_failed_at`. Service-only (no RLS policy) |
| `sessions` | `id`, `user_id`, `device_id`, `token_hash` (unique), `csrf_token_hash`, `created_at`, `expires_at`, `absolute_expires_at`, `reauthenticated_at`, `last_seen_at`, `revoked_at`. `expires_at <= absolute_expires_at`; absolute expiry after creation. Composite device FK with `ON DELETE SET NULL (device_id)`. Index `(user_id, expires_at)` |
| `trusted_devices` | `id`, `user_id`, `name` (1–64), `platform` (1–100), `token_hash` (unique), `created_at`, `last_used_at`, `expires_at`, `revoked_at`. `expires_at > created_at`. Index `(user_id, expires_at)` |
| `recovery_codes` | `id`, `user_id`, `code_hash`, `created_at`, `used_at`, `revoked_at`. Unique `(user_id, code_hash)`; a row cannot be both used and revoked; partial index on active rows per user |
| `device_reset_requests` | `id`, `user_id`, `device_id`, `status` (PENDING/COMPLETED/CANCELLED/EXPIRED), `created_at`, `effective_at` (`created_at + 48 hours`), `expires_at` (`effective_at + 7 days`), `completed_at`, `cancelled_at`, `cancel_reason` (REAUTH_SESSION/PASSWORD_SIGNIN/RECOVERY_CODE), `cancelled_by_session_id`. One PENDING row per user (`one_open_device_reset`). Device and cancelling-session composite FKs. CHECK constraints tie each status to its fields; trigger enforces transition timing and cancellation rules (section 5.9). Index `(status, expires_at)` |
| `recovery_code_attempts` | `id`, `username_hash`, `address_hash`, `attempted_at`. Failed entries only; indexes on `(username_hash, attempted_at)` and `(address_hash, attempted_at)`. Service-only |
| `auth_rate_limits` | `scope`, `key_hash`, `window_start` (composite PK), `count >= 0`, `blocked_until`. Service-only |

### 3.2 Ledger

| Table | Columns and key rules |
|---|---|
| `accounts` | `id`, `user_id`, `name` (1–100), `type` (CASH/BANK/EWALLET/CARD), `currency`, `status` (ACTIVE/ARCHIVED), `description` (≤500), `withdrawal_fee`, `credit_limit`, `due_day` (1–31). Unique `(user_id, id)` and `(user_id, id, currency)`. BANK requires a non-null fee; non-BANK forbids one; CARD allows `credit_limit` and `due_day` to be NULL or set; non-CARD forbids both. Fee and limit scale are trigger-checked (section 5). Creating an account creates its ledger account in the same statement via an AFTER INSERT trigger |
| `categories` | `id`, `user_id`, `name` (1–100), `kind` (INCOME/EXPENSE), `parent_id`, `archived_at`, `system_key` (NULL for custom categories; `^(income|expense)_[a-z_]+$` for built-ins, root only and matching `kind`). Unique `(user_id, id)`; unique name per `(user_id, parent_id, name, kind)` with `NULLS NOT DISTINCT`; same-user parent FK; `parent_id <> id`; unique partial `(user_id, system_key) WHERE system_key IS NOT NULL`. Built-ins are seeded at signup (section 5.3) |
| `tags` | `id`, `user_id`, `name` (1–50), `archived_at`. Unique `(user_id, id)` and `(user_id, name)` |
| `ledger_accounts` | `id`, `user_id`, `kind` (ACCOUNT/CATEGORY/SYSTEM), `currency`, `account_id`, `category_id`, `system_code` (OPENING_EQUITY or FX_CLEARING). Exactly one owner (`num_nonnulls(...) = 1`) and `kind` must match the owner. Unique `(user_id, id)`, `(user_id, id, currency)`; partial unique `ledger_per_account (account_id)`, `ledger_per_category (user_id, category_id, currency)`, `ledger_per_system (user_id, system_code, currency)`. Composite FKs to accounts (including currency) and categories |
| `transactions` | `id`, `user_id`, `type` (OPENING_BALANCE/INCOME/EXPENSE/TRANSFER/REFUND/REVERSAL), `status` (DRAFT/POSTED), `effective_date`, `posted_at`, `correction_id`, `correction_role` (REVERSAL/REPLACEMENT), `original_transaction_id`, `payee` (≤120), `notes` (≤1000), `fx_rate` (scale ≤10), `fx_rate_date`, `fx_rate_source` (1–50). Unique `(user_id, id)`; partial unique `one_reversal (user_id, original_transaction_id) WHERE type = 'REVERSAL' AND status = 'POSTED'`; partial unique `transactions_correction_role_key (user_id, correction_id, correction_role)`. Composite, non-deferred FK `(user_id, original_transaction_id)` to `transactions`; deferred FK `(user_id, correction_id)` to `corrections`; deferred correction FKs are declared on `corrections`. Checks require REVERSAL to have an original and other types to forbid one except REFUND (optional); FX fields all NULL or all set; DRAFT has `posted_at IS NULL`, POSTED has it set; correction id and role paired; role REVERSAL only on type REVERSAL and role REPLACEMENT never on type REVERSAL. Index `(user_id, effective_date, posted_at DESC, id DESC)` and partial index `(user_id, correction_id)` |
| `transaction_drafts` | `id`, `user_id`, `payload` (JSON object, at most 16 KB), `created_at`, `updated_at`. Unique `(user_id, id)`; index `updated_at`. No postings and no ledger effect |
| `postings` | `id` (identity), `user_id`, `transaction_id`, `ledger_account_id`, `amount` (constraints in section 1), `currency`. Composite FKs: `(user_id, transaction_id)` to transactions (ON DELETE CASCADE), `(user_id, ledger_account_id, currency)` to ledger accounts. Indexes `(user_id, ledger_account_id)` and `(user_id, transaction_id)` |
| `transaction_tags` | `user_id`, `transaction_id`, `tag_id`; PK `(transaction_id, tag_id)`. Composite FKs to transactions (ON DELETE CASCADE) and tags |
| `corrections` | `id`, `user_id`, `original_transaction_id`, `reversal_transaction_id`, `replacement_transaction_id`, `created_at`. All three transaction FKs are `(user_id, ...)` and `DEFERRABLE INITIALLY DEFERRED`; distinct check on the three IDs; unique `one_correction_per_reversal` and `one_correction_per_replacement`. A deferred constraint trigger (`corrections_validate`) validates the aggregate at commit (section 5.6) |

### 3.3 Budgeting, currency and platform

| Table | Columns and key rules |
|---|---|
| `budgets` | `id`, `user_id`, `category_id` (NULL for an overall budget), `month` (first of month), `limit_amount`, `currency`. Composite FK `(user_id, category_id)` to categories. Unique `one_budget (user_id, month, category_id)` with `NULLS NOT DISTINCT`. Explicit currency independent of the reporting currency |
| `exchange_rates` | `id` (identity), `user_id`, `base`, `quote`, `rate_date`, `rate`, `source` (1–50), `fetched_at`. `base <> quote`; `rate > 0`; `rate_date` from 2000-01-01 to `current_date + 1`; CHECK `(source = 'MANUAL') = (user_id IS NOT NULL)`. Partial unique `exchange_rates_manual_key (user_id, base, quote, rate_date) WHERE source = 'MANUAL'` and `exchange_rates_fetched_key (base, quote, rate_date, source) WHERE user_id IS NULL` |
| `idempotency_keys` | `user_id`, `scope` (1–100), `key` (1–200), `request_hash` (bytea), `response_status` (200–599), `resource_id`, `response_body` (NULL only when `response_status = 204`; otherwise a JSON object of at most 16 KB), `created_at`, `expires_at`. PK `(user_id, scope, key)`; `expires_at = created_at + interval '7 days'`; index `expires_at`; `app_user` has DELETE for expired rows |
| `job_runs` | `job_name`, `run_key` (composite PK), `worker_id`, `status` (RUNNING/SUCCEEDED/FAILED), `attempts >= 1`, `started_at`, `heartbeat_at`, `finished_at`, `last_error`. CHECK `(status = 'RUNNING') = (finished_at IS NULL)`; index `heartbeat_at`. Service-only |

### 3.4 Audit, lifecycle and external records

| Table | Columns and key rules |
|---|---|
| `audit_metadata_keys` | `key` PK matching `^[a-z_]+$`. Seeded with `reason_code`, `scope`, `result_code`, `rate_limit_scope`, `privacy_notice_version`, `method`, `count` |
| `audit_event_types` | `(action, target_type)` PK. `action` matches `^[a-z][a-z0-9_.-]{2,63}$`; `target_type` matches `^[a-z][a-z0-9_.-]{2,39}$`. Seeded with every action used by the application (listed in `docs/planning/03-System-Architecture.md` section 7.6, including `privacy.request.submit` on `privacy_request`) |
| `audit_events` | `id` (identity), `actor_id` (uuid, nullable), `action`, `target_type`, `target_id` (uuid, nullable), `outcome` (SUCCESS/FAILURE/DENIED), `request_id`, `address_hash` (bytea), `metadata` (JSON object, at most 2 KB), `occurred_at`. Composite FK `(action, target_type)` to `audit_event_types`. `actor_id`/`target_id` are deliberately not foreign keys, so audit survives erasure. Index `occurred_at` |
| `privacy_requests` | `id`, `contact` (1–200), `message` (1–4000), `created_at`, `expires_at` (`created_at + 12 months`). Not user-owned and no FK to `users`. Forced RLS with no policies; insert only by `app_auth`; select/delete only by `lifecycle_worker` (delete only once expired); immutable; index `expires_at` |
| `erasure_jobs` | `user_id` PK (no FK to `users`), `state` (JOURNAL_PENDING/JOURNALED/DB_ERASED/COMPLETE), `requested_at`, `journal_written_at`, `journal_version` (1–200), `erased_at`, `journal_acked_at`, `attempts >= 0`, `last_error`, `updated_at`. State CHECK constraints require journal written and version in JOURNALED or later, `erased_at` in DB_ERASED or later, and `journal_acked_at` exactly in COMPLETE. Index `(state, updated_at)` |
| `erasure_journal` (external) | Not a database table. A WORM object in an Object Lock bucket outside the primary database and its backups, addressed deterministically and holding `{userId, erasedAt, version}` (or `journalVersion`). Used to re-erase after a restore (section 5.11) |

## 4. Roles, grants and row-level security

### 4.1 Roles

All five roles are `NOLOGIN` in the schema. Production creates login credentials that are members of exactly one of them. The migration/owner connection is never used by the application.

| Role | Attributes | Used by | Grants in summary |
|---|---|---|---|
| `app_user` | RLS applies | Every authenticated financial, reporting, settings and export route | SELECT on reference tables and **column-limited** `users` (`id`, `username`, `reporting_currency`, `time_zone`, `preferences`, `adult_attested_at`, `terms_version`, `privacy_notice_version`, `created_at`, `deletion_requested_at`, `deletion_effective_at`; `password_hash` is hidden); UPDATE on `users` only `(reporting_currency, time_zone, preferences)`; read-only SELECT on `sessions` for session revalidation; SELECT/INSERT/UPDATE/DELETE on accounts, categories, tags, budgets, drafts, transactions, postings, transaction_tags, exchange_rates (SELECT global/own; writes RLS-limited to own manual rows), idempotency_keys (DELETE only to remove expired rows); SELECT/INSERT on ledger_accounts and corrections; INSERT on audit_events. No identity-table writes; no grant on audit read, erasure jobs, job runs, rate-limit/attempt/bucket tables or privacy requests; no EXECUTE on `erase_user_data` |
| `app_auth` | `BYPASSRLS` | Pre-authentication identity endpoints and security routes (signup, sign-in, recovery-code entry, trusted-device recovery, session resolution, sign-out, reauthentication, password change, recovery-code regeneration, session/device revocation, device-reset cancellation), rate-limit counters, privacy-request submit and built-in seeding | SELECT/INSERT/UPDATE on `users` (including deletion fields); full DML on sign-in buckets, recovery-code attempts and auth rate limits; SELECT/INSERT/UPDATE on sessions, trusted devices, recovery codes, device reset requests; INSERT on `privacy_requests`; SELECT on reference tables; INSERT on `audit_events`; EXECUTE on `seed_builtin_categories(uuid)`. **No grant on any ledger, budget, rate, draft, idempotency, correction or job table** |
| `lifecycle_worker` | `BYPASSRLS` | Scheduled worker process | SELECT on `users`; column-limited UPDATE on `users` (`deletion_requested_at`, `deletion_effective_at`) so `SELECT ... FOR UPDATE` can lock due rows, with `guard_user` rejecting any worker change; full DML on `erasure_jobs`; SELECT/INSERT/UPDATE on `job_runs`; SELECT/UPDATE/DELETE on sessions, trusted devices, device reset requests, recovery-code attempts, auth rate limits, sign-in buckets, idempotency keys and transaction drafts; SELECT/DELETE on `privacy_requests` (delete only after expiry); SELECT/INSERT/DELETE on exchange rates; INSERT on audit_events |
| `eraser` | `BYPASSRLS` | Only a small separate connection used to call `erase_user_data(uuid)` | SELECT on all tables **except `privacy_requests`** (explicitly revoked); DELETE on the user-owned tables listed in section 5.11; SELECT and column UPDATE `(state, erased_at, updated_at)` on `erasure_jobs`; column UPDATE `(actor_id, target_id)` on `audit_events`; EXECUTE on `erase_user_data(uuid)` |
| `audit_maintenance` | `BYPASSRLS` | Daily audit retention job | SELECT, DELETE on `audit_events` only |

### 4.2 `app.user_id` and policies

`app_user_id()` returns `NULLIF(current_setting('app.user_id', true), '')::uuid`. Every authenticated transaction sets the role and value locally:

```sql
BEGIN;
SET LOCAL ROLE app_user;
SET LOCAL app.user_id = '<verified-session-user-uuid>';
-- repositories run here; RLS filters every tenant table by app_user_id()
COMMIT;
```

The user ID comes only from the verified server-side session, never from request JSON. On a pooled connection the transaction-local settings disappear at COMMIT or ROLLBACK. Missing or blank `app.user_id` makes every policy comparison null, so no tenant rows are visible or writable. Session resolution, credential writes and security routes run under `app_auth`; mixed operations resolve the session under `app_auth` and then run financial work under `app_user` with `app.user_id` set. `app_user` can read its own session row (read-only, RLS-filtered) for revalidation but cannot modify it.

Every tenant table has `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY` (so table owners are also subject). Policies:

| Table | Policy |
|---|---|
| `users` | ALL: `id = app_user_id()` for USING and WITH CHECK |
| `accounts`, `categories`, `tags`, `ledger_accounts`, `transactions`, `transaction_drafts`, `postings`, `transaction_tags`, `budgets`, `idempotency_keys`, `recovery_codes`, `trusted_devices`, `sessions`, `device_reset_requests`, `corrections` | ALL (`tenant_isolation`): `user_id = app_user_id()` for USING and WITH CHECK |
| `exchange_rates` | SELECT: `user_id IS NULL OR user_id = app_user_id()`; INSERT: `user_id = app_user_id() AND source = 'MANUAL'`; UPDATE and DELETE: `user_id = app_user_id() AND source = 'MANUAL'` |
| `audit_events` | INSERT only: `actor_id IS NULL OR actor_id = app_user_id()`. No SELECT, UPDATE or DELETE policy and no grant to request roles |

Service-only tables have RLS enabled and forced with **no policies**: `erasure_jobs`, `job_runs`, `recovery_code_attempts`, `auth_rate_limits`, `sign_in_attempt_buckets` and `privacy_requests`. `app_user` cannot read them even if a future migration accidentally grants access, because the only roles with privileges there are `BYPASSRLS` roles (and `privacy_requests` is reachable only by `app_auth` insert and `lifecycle_worker` select/delete). `currencies`, `audit_event_types` and `audit_metadata_keys` are reference tables with no RLS.

`app_auth` bypasses RLS by design because it must look up a username and credential rows before any user identity exists. It is the one deliberate exception, and its grant list excludes all financial tables. Only `eraser` can call `erase_user_data`; `app_user` has no EXECUTE privilege.

### 4.3 What the request roles cannot do

- `app_user` cannot SELECT audit history (`permission denied`), read erasure jobs, job runs, privacy requests or rate-limit tables, or INSERT into them.
- `app_user` cannot select `users.password_hash` (column grant), cannot update `password_hash`, `username`, attestation columns or deletion fields, and cannot write `sessions`, `trusted_devices`, `recovery_codes` or `device_reset_requests`; those belong to `app_auth`. It may read its own `sessions` row for validation only.
- `app_user` cannot TRUNCATE tables (no TRUNCATE grant). Sequence USAGE/SELECT is granted to `app_user`, `app_auth` and `lifecycle_worker` for inserts; `eraser` and `audit_maintenance` have no sequence grant. `app_user` has no DELETE on `audit_events` and no EXECUTE on `seed_builtin_categories` or `erase_user_data`.
- `app_auth` can insert `privacy_requests` and execute `seed_builtin_categories(uuid)`; it cannot read or delete privacy requests, and it has no financial-table grant.
- `audit_maintenance` can delete only audit rows whose `occurred_at` is more than 12 months old; the trigger rejects younger rows.
- `lifecycle_worker` can delete an `erasure_jobs` row only when it is COMPLETE and acknowledged more than 35 days ago, and can delete a `privacy_requests` row only once `expires_at <= clock_timestamp()`; the triggers reject everything else, including DELETE by any other role.
- `lifecycle_worker` can lock a due `users` row `FOR UPDATE` (the column UPDATE privilege is needed for row locking) but `guard_user` rejects every worker UPDATE to `users`; the worker cannot change deletion state, only claim the row to insert the job.
- `eraser` can only null `audit_events.actor_id`/`target_id`; every other audit column must be unchanged, it can only change `erasure_jobs.state`, `erased_at` and `updated_at`, and it has no SELECT on `privacy_requests`.

## 5. What the database enforces

Rules marked **trigger** run in `BEFORE`/`AFTER` row triggers and apply to every role except where an erasure exception is stated. The test suite exercises both valid and invalid cases.

### 5.1 Ownership and referential integrity

- `accounts (user_id, id, currency)` and `ledger_accounts (user_id, account_id, currency)` force a ledger account to reference its owner's account and currency. A ledger account's category must belong to the same user.
- `transactions.original_transaction_id` references `transactions (user_id, id)`, so a refund or reversal can only point at another row of the same user.
- `postings` references the owning transaction and ledger account including user and currency. A posting can never use another user's ledger account or a currency that differs from the ledger account's.
- `transaction_tags` references the owning transaction and tag. A user cannot attach another user's tag.
- `budgets` references the user's own category.
- `corrections` references three transactions of the same user; the deferred check in 5.6 validates their roles and types.
- Built-in categories are copied per user at signup by `seed_builtin_categories(user_id)` (15 rows in one statement, idempotent), so there is no shared-category exception to these foreign keys. The 10 supported currencies are seeded once in the reference table.

### 5.2 Accounts and ledger accounts

- `create_account_ledger` (AFTER INSERT on `accounts`) inserts one `ledger_accounts` row of kind `ACCOUNT` in the same statement. Every account therefore has a ledger account from creation.
- `guard_ledger_account`: reject UPDATE; reject DELETE unless the owning account is gone or `current_user = 'eraser'`. Ledger accounts are deleted only with their owner (or erasure).
- `guard_account`:
  - Withdrawal fee and credit limit must fit the currency's decimal places.
  - DELETE is allowed only if no posting exists on the account's ledger account, except under `eraser`.
  - Type and currency cannot change once a ledger account exists (which is always, for accounts created normally).
  - ACTIVE → ARCHIVED is allowed only when the sum of **POSTED** postings on the account's ledger is zero. ARCHIVED → ACTIVE (unarchive) is allowed (the application also checks it is still zero, which archiving guarantees).
  - Constraints: BANK requires a withdrawal fee and other types forbid one; non-CARD forbids `credit_limit` and `due_day`; a CARD may omit both, and when present they are validated and scale-checked.
- `guard_posting` and `guard_transaction` reject any posting to an account whose status is not ACTIVE (including reversals and refunds). An archived account stays closed until explicitly unarchived. Posting locks every referenced account, category and tag `FOR SHARE` in ID order before these checks, and `guard_account` updates lock the account row, so a concurrent archive and posting serialize (concurrency checks 3–4).

### 5.3 Categories and tags

**Built-in starter categories.** Signup calls `seed_builtin_categories(user_id)` under `app_auth`; it inserts these 15 root categories with stable `system_key` values:

| Kind | Names and `system_key` |
|---|---|
| INCOME | Salary `income_salary`, Business `income_business`, Interest `income_interest`, Other income `income_other` |
| EXPENSE | Food `expense_food`, Transport `expense_transport`, Housing `expense_housing`, Utilities `expense_utilities`, Health `expense_health`, Education `expense_education`, Entertainment `expense_entertainment`, Shopping `expense_shopping`, Personal care `expense_personal_care`, Bank charges `expense_bank_charges`, Other expense `expense_other` |

`system_key` is NULL for custom categories, immutable once set, must match the kind prefix, and may only appear on a root category; `(user_id, system_key)` is unique where non-null. Built-ins cannot be renamed, archived, reparented, kind-changed, user-changed or deleted; only `eraser` may delete them during erasure. `app_user` cannot insert a row with a `system_key` (`SE016`); the seeding function is `SECURITY DEFINER`, narrow (target user must exist, `SE134`), resets `app.user_id`, is atomic and uses `ON CONFLICT DO NOTHING` so a retry is idempotent. EXECUTE is granted only to `app_auth`.

`guard_category` for custom categories:

- Parent and child must have the same `kind`. A category cannot be its own parent. Re-parenting is rejected if the recursive ancestor walk reaches the category (cycle). Parent must exist for the same user.
- A subcategory cannot be active under an archived parent; a subcategory cannot be unarchived while its parent is archived.
- Archiving a parent (on INSERT with `archived_at` or UPDATE setting it) is rejected while any active child exists; this and all protections below do not allow built-ins to be archived.
- `kind` cannot change once the category has any ledger account, any child category or any budget.
- DELETE is allowed only when the category has no ledger account, no child category and no budget, except under `eraser`.
- Archived categories: `guard_posting` and `guard_transaction` reject postings to archived category ledger accounts, **except** in a `REVERSAL` (the reversal of an earlier transaction may touch the category) or in a linked `REFUND` (`original_transaction_id IS NOT NULL`). New income/expense postings, unlinked refunds and corrections' replacement postings cannot use an archived category.

`guard_tag`:

- A tag always starts active (`archived_at` must be NULL on INSERT).
- `user_id` is immutable.
- A tag that has ever been attached to a transaction cannot be renamed (UPDATE name rejected) or deleted (DELETE rejected while `transaction_tags` references it). A used tag can still be archived.
- An unused tag may be deleted.
- `guard_transaction_tag` rejects attaching an archived tag. After the transaction is POSTED, the tag link is immutable to request roles: `guard_transaction_tag` rejects INSERT, UPDATE and DELETE when the transaction is POSTED (eraser may delete during erasure). `guard_transaction` also rejects posting a transaction whose tags include an archived tag.

### 5.4 Transaction lifecycle and posting templates

`guard_transaction`:

- On INSERT the row must be DRAFT with `posted_at IS NULL`; DRAFT rows have no balance/template checks yet.
- On UPDATE: `user_id` and `type` are fixed. A POSTED row can never be updated. A DRAFT row can be edited freely (no posting checks until it is posted). Posting is the transition DRAFT → POSTED. `effective_date` is checked on every INSERT and UPDATE: between 2000-01-01 and today in the user's `time_zone` (`now() AT TIME ZONE users.time_zone`).
- On the posting UPDATE, the trigger:
  1. requires at least two postings;
  2. requires each currency's postings to sum to zero (unbalanced rejected);
  3. rejects any posting whose amount has more decimal places than its currency allows;
  4. locks every referenced account, category and tag row `FOR SHARE` in ID order so a concurrent archive waits, then checks the archived state;
  5. rejects postings to archived accounts;
  6. rejects postings to archived categories under the exceptions in 5.3;
  7. rejects tags that are archived;
  8. enforces FX-field rules: a TRANSFER may span one or two currencies; if two, `fx_rate`, `fx_rate_date` and `fx_rate_source` must all be present; if one, they must all be absent. A REVERSAL may span at most two currencies. Every other type must be single-currency and have no FX fields;
  9. applies the template for `NEW.type` below;
  10. sets `posted_at := COALESCE(posted_at, now())`.

`guard_posting` and `guard_transaction_tag` lock the transaction row `FOR SHARE` when inserting/updating a posting or tag and reject changes once POSTED (except eraser during erasure). Sequence numbers and timing are thus enforced even if the application posts through a different code path.

| Type | Template enforced at posting |
|---|---|
| `OPENING_BALANCE` | Single currency. Exactly two postings: one `ACCOUNT` ledger posting and one `SYSTEM/OPENING_EQUITY` posting. For a CARD account the account posting must be negative (debt). The account row is locked `FOR UPDATE`. Rejected if another posted `OPENING_BALANCE` for the same account exists with no posted reversal. |
| `INCOME` | Single currency, no system accounts. Every ACCOUNT posting positive; every CATEGORY posting negative and on an INCOME category. At least one receiving account posting and at least one income-category posting. |
| `EXPENSE` | Single currency, no system accounts. Every ACCOUNT posting negative; every CATEGORY posting positive and on an EXPENSE category. At least one account posting and at least one expense-category posting. Multiple accounts or categories allowed (split expenses). |
| `TRANSFER` same currency | No system accounts. Every CATEGORY posting must be positive on an EXPENSE category (the fee). Over all postings on ACCOUNT ledger accounts, there must be exactly one net-negative account and one net-positive account. |
| `TRANSFER` cross currency | Exactly two currencies and FX fields present. Only `SYSTEM/FX_CLEARING` ledger accounts; clearing postings in both currencies; clearing is net positive in exactly one currency (the source currency) and net negative in the other (the destination currency). In the source currency: all ACCOUNT postings negative and exactly one account, all CATEGORY postings positive on an EXPENSE category (the fee), clearing positive. In the destination currency: all ACCOUNT postings positive and exactly one account, clearing negative, no category postings. Every account's currency equals its postings' currency via the ledger FK. |
| `REFUND` | Single currency, no system accounts. ACCOUNT postings positive; CATEGORY postings negative on an EXPENSE category; at least one receiving account and one expense category. If `original_transaction_id` is NULL (unlinked): no further checks, and it is the path for money returned in another currency or to another category. If linked: the original must be POSTED, of type `EXPENSE`, and have no posted reversal (the original row is locked `FOR UPDATE`); the refund's effective date cannot be before the purchase's effective date; every posting of the refund must be in the original's currency; for each category in the refund, that category must exist on the original and `previously unreversed linked refunds for that category + this refund's amount for that category <= the original's posting on that category`. This is a per-category cap, not a single total. |
| `REVERSAL` | Original must be POSTED and not itself a REVERSAL (row locked `FOR UPDATE`). Effective date must equal the original's. FX fields must equal the original's (`IS DISTINCT FROM` check on rate, date and source). No other posted reversal may reference the same original. Postings grouped by `(ledger_account_id, currency)` must be the exact negation of the original's groups (full outer join; any added or missing ledger account or changed amount fails). Rejected while any linked REFUND on the original is posted without its own posted reversal. Works for two-currency originals (cross-currency transfers), because grouping by ledger account and currency mirrors both currencies. |

`one_reversal` (partial unique index) is the database's final guard against two simultaneous posted reversals of the same original even if trigger serialization is bypassed: the second insert/update fails the unique index. Combined with `FOR UPDATE` on the original, simultaneous refunds and reversals serialize.

The stored rate on a cross-currency transfer is written by the application per PRD TRF-4. The database checks presence, positivity, scale at most 10 and that reversals copy it; it does not recompute `amount received / (amount sent - fee)`.

### 5.5 Corrections

A correction is one `corrections` row, one posted `REVERSAL` and one posted replacement of the same type, all committed together:

- `corrections` FKs to the three transactions and `transactions.correction_id → corrections` are `DEFERRABLE INITIALLY DEFERRED`. Rows can be inserted in any order inside one transaction; at COMMIT every FK is checked.
- A deferred constraint trigger `corrections_validate` runs at commit and requires: original is POSTED and not a REVERSAL; reversal exists, is POSTED, has type REVERSAL, references the same original, and carries this correction ID with role REVERSAL; replacement exists, is POSTED, has a type other than REVERSAL, carries this correction ID with role REPLACEMENT, and has **the same type as the original**.
- Partial unique indexes `one_correction_per_reversal`, `one_correction_per_replacement` and `transactions_correction_role_key` allow at most one reversal and one replacement per correction, and one correction role per transaction.
- The reversal is an ordinary REVERSAL: `one_reversal`, the mirror check and the "no unreversed linked refunds" check apply. A corrected original therefore cannot be reversed again. The replacement is posted through its own type's template. Reversing the replacement later is an ordinary reversal, or correcting it is a new correction, like any other posted transaction.
- `guard_correction` makes correction rows immutable to request roles (only eraser may delete them during erasure).
- `guard_transaction` forbids a replacement that is a REVERSAL via the `transactions_correction_role` CHECK, and forbids changing `type` after insert.

### 5.6 Immutability summary

| Record | Rule |
|---|---|
| Posted `transactions` | No UPDATE (any column) except through `guard_transaction`'s transition from DRAFT to POSTED; DELETE only by `eraser` |
| Posted `postings` | No INSERT/UPDATE/DELETE once the transaction is POSTED; `eraser` may delete during erasure |
| Posted `transaction_tags` | No INSERT/UPDATE/DELETE once POSTED; eraser may delete during erasure |
| `ledger_accounts` | No UPDATE; DELETE only with owner or eraser |
| `corrections` | No UPDATE; DELETE only by eraser |
| `audit_events` | No general UPDATE/DELETE; eraser may only null actor/target; audit_maintenance may delete older than 12 months |
| `transactions` rows with `status = 'DRAFT'` | May be edited until posted; separate `transaction_drafts` rows hold pre-entry payloads and are removed when posted |

### 5.7 Budgets

- `limit_amount` must be positive and fit the currency's decimal places (trigger check); `month` is the first day of a month; currency is explicit.
- Unique `one_budget (user_id, month, category_id) NULLS NOT DISTINCT` ensures one overall budget and one budget per category per month.
- `guard_budget` requires a category to exist for the user, be an EXPENSE category, and rejects a change of category to one that already has a budget for that month.
- For an archived category, the budget is read-only: INSERT is rejected, and UPDATE is rejected if `limit_amount`, `currency`, `category_id` or `month` changes. Deleting a budget for an archived category remains allowed (it does not change a limit).

### 5.8 Exchange rates

- Constraints as in section 3.3, including `(source = 'MANUAL') = (user_id IS NOT NULL)`.
- RLS restricts `app_user`: SELECT sees global fetched rows and its own manual rows; INSERT allows only its own `MANUAL` rows; UPDATE/DELETE allow only its own `MANUAL` rows. A user cannot alter a fetched rate or another user's manual rate even with a direct SQL statement.
- `lifecycle_worker` has SELECT/INSERT/DELETE on the table with no RLS because it bypasses RLS. It uses DELETE only to refresh fetched rows for a pair/date or during erasure/retention; deleting another user's manual rate is not something the worker SQL is permitted to do by policy, and the database does not constrain that bypass role beyond its grants. Normal manual-rate deletion is by the owning `app_user`.
- The lookup policy (most recent date on or before the needed date; temporary manual rate wins on a tie) is a query in section 6; uniqueness is per-user/pair/date for manual rates and per-pair/date/source for global fetched rates.

### 5.9 Identity, sessions, device reset and recovery

- `users` trigger `guard_user`: username, `adult_attested_at`, `terms_version`, `privacy_notice_version` immutable; a deletion request whose grace period has ended cannot be cancelled (the check uses `clock_timestamp()`, so a cancellation that waited on a lock past the effective time is refused); a pending deletion's requested/effective times cannot be edited (only cleared together on cancellation); `lifecycle_worker` cannot modify any user row. Deletion fields are paired and exactly 30 days apart by CHECK. Deletion request and cancellation run under `app_auth`; `app_user` has no grant on those columns.
- `sessions`: token and CSRF token hashes are stored, never tokens; `expires_at <= absolute_expires_at`; absolute expiry after creation. Lazy expiry and reauthentication timestamps are application-managed. `device_id` must be one of the user's devices (composite FK). Credential, session, trusted-device, recovery-code and device-reset writes belong to `app_auth`; `app_user` has SELECT only (RLS-filtered) for revalidation. Reauthentication and password change rotate the token and CSRF hashes in place on the same row, preserving `created_at` for cancellation checks; the CSRF token is derived as `HMAC-SHA-256(serverKey, sessionToken)` and only its SHA-256 hash is stored.
- `trusted_devices`: token hash unique; expiry after creation. Unique per user/id for the device-reset FK.
- `device_reset_requests`: trigger `guard_device_reset`:
  - INSERT must be PENDING; `effective_at = created_at + 48 hours`; `expires_at = effective_at + 7 days`; the device must belong to the user. `one_open_device_reset` allows only one PENDING request per user.
  - UPDATE is rejected unless the row is PENDING.
  - COMPLETED requires `now() >= effective_at`, `now() <= expires_at` and `completed_at IS NOT NULL`.
  - CANCELLED with `REAUTH_SESSION` requires `cancelled_by_session_id` to be an existing session of the same user that was created before the request, is not revoked (`revoked_at IS NULL`), and has `reauthenticated_at` within the previous 15 minutes (`reauthenticated_at >= now() - interval '15 minutes'`). CANCELLED with `PASSWORD_SIGNIN` or `RECOVERY_CODE` must have `cancelled_by_session_id IS NULL` (those flows are not tied to a session).
  - EXPIRED requires `now() > expires_at`.
  - CHECK constraints tie status to its timestamp/reason fields.
  - The database does not itself change the password, revoke sessions/devices or rotate recovery codes on completion; the Identity module does all of that in the same transaction as the status UPDATE (architecture section 8 / PRD AUTH trusted-device rules).
- `recovery_codes`: hash only; unique per user; a row cannot be both used and revoked; revocation is an UPDATE to `revoked_at`, rotation inserts a new set in the same transaction.

### 5.10 Audit

- `(action, target_type)` must exist in `audit_event_types` via the composite FK. Unknown actions or target types cannot be inserted.
- `guard_audit` on INSERT requires metadata to be a JSON object, each key to exist in `audit_metadata_keys`, each value to be a string, number, boolean or null (no nested objects/arrays), and each string to be at most 100 characters. The 2 KB column CHECK bounds total size.
- On UPDATE only `eraser` is allowed, and only to null `actor_id`/`target_id` while every other column is unchanged (or to leave them unchanged).
- On DELETE only `audit_maintenance` is allowed, and only when `occurred_at < now() - interval '12 months'`.
- `audit_events` has no FK to `users`, so scrubbed history survives deletion of the profile with only the identity columns nulled. The public privacy contact form writes `privacy.request.submit` targeting `privacy_request`.

### 5.11 Erasure job state machine and `erase_user_data`

`erasure_jobs` columns and CHECKs are in section 3.4. `guard_erasure_job` enforces:

- INSERT must be `JOURNAL_PENDING` with no journal/erased/acknowledged timestamps.
- State changes only follow `JOURNAL_PENDING → JOURNALED → DB_ERASED → COMPLETE`. Updates that leave `state` unchanged are allowed (for `attempts`, `last_error`, `updated_at`). Skipping a state or moving backwards raises `invalid erasure job transition`.
- The CHECK constraints also refuse `JOURNALED` without `journal_written_at` and `journal_version`, `DB_ERASED` without `erased_at`, and `COMPLETE` without `journal_acked_at`.

`guard_erasure_job_delete` allows DELETE only when `current_user = 'lifecycle_worker'`, `state = 'COMPLETE'` and `journal_acked_at < now() - interval '35 days'`. No owner, admin or application role can delete an erasure job; `eraser` has no DELETE on the table.

`erase_user_data(target_user uuid)` is a `SECURITY INVOKER` function, granted EXECUTE only to `eraser`. In one statement/transaction it:

1. Locks the job `FOR UPDATE` and raises unless its state is `JOURNALED`.
2. Sets `audit_events.actor_id := NULL` where it equals `target_user` and `target_id := NULL` where it equals `target_user` (the audit guard permits only this change under `eraser`).
3. Deletes every guarded child directly in foreign-key order so no cascade runs under a different role: postings, transaction_tags, transaction_drafts, budgets, exchange_rates, idempotency_keys, recovery_codes, device_reset_requests, sessions, trusted_devices, corrections, transactions, ledger_accounts, accounts, tags, categories, then the `users` row. Rate-limit, recovery-code attempt and sign-in bucket rows are keyed by HMAC hashes rather than `user_id`, so they are not deleted here; they expire under the 30-day retention purge. `privacy_requests` is not user-owned and is not touched by erasure; the eraser has no SELECT on it and `lifecycle_worker` purges it after 12 months.
4. Marks the job `DB_ERASED` with `erased_at = now()`.
5. Returns `FOUND` from the user delete (true when a row was removed).

If any step fails, the whole transaction rolls back: the profile remains and the job stays `JOURNALED` for retry. A second call for the same user fails because the job is already `DB_ERASED`, not `JOURNALED`. The external journal write and read-back acknowledgement are outside this function (`lifecycle_worker` sets `JOURNALED` and `COMPLETE`); nothing in the database makes an unjournaled job deletable.

### 5.12 Jobs, privacy requests and draft/attempt retention

- `job_runs` stores one row per `(job_name, run_key)` with heartbeat, attempts, status and error. The schema does not implement locking; the worker uses `pg_try_advisory_xact_lock` for singleton jobs and `FOR UPDATE SKIP LOCKED` row claims for per-user jobs, as described in `docs/planning/03-System-Architecture.md` section 9.1. Heartbeat older than 15 minutes makes a RUNNING row eligible for a new attempt by the next worker; `attempts` is incremented and `finished_at` remains NULL until a run finishes.
- `privacy_requests`: constraints require `contact` 1–200 and `message` 1–4000 characters, and `expires_at = created_at + 12 months`. The table has forced RLS with no policies, so only BYPASSRLS roles with explicit grants reach it. `app_auth` has INSERT only. `guard_privacy_request` rejects every UPDATE (`SE132`) and every DELETE unless `current_user = 'lifecycle_worker'` and `expires_at <= clock_timestamp()` (`SE133`). `eraser` has no SELECT. The worker purges expired requests after 12 months.
- `transaction_drafts` has `updated_at` indexed for the 90-day idle purge performed by `lifecycle_worker`.
- `sign_in_attempt_buckets` indexes `last_failed_at`; `recovery_code_attempts` indexes both hash columns; `idempotency_keys` indexes `expires_at`; `privacy_requests` indexes `expires_at`; `sessions`, `trusted_devices`, `device_reset_requests` have expiry indexes; `audit_events` indexes `occurred_at`. Purge schedules are in `docs/planning/03-System-Architecture.md` section 9.1 and the PRD retention table.
- Every trigger `RAISE EXCEPTION` carries a stable unique SQLSTATE from `SE001` to `SE136` for deterministic API error mapping; check constraints keep PostgreSQL's default class and are identified by their named constraints.

### 5.13 Rules owned by the application, not the database

The DDL does **not** verify or enforce:

- password hashing parameters, Argon2id timing, dummy-hash verification, or password length/NFC (the API does this before hashing);
- generation, secrecy or constant-time comparison of session, CSRF, device and recovery-code tokens (only hashes are stored); the CSRF value is derived as `HMAC-SHA-256(serverKey, sessionToken)` by the API, and the database cannot prove that derivation;
- choosing the `app_auth`/`app_user` role split for each route (mixed operations resolve the session under `app_auth` then run financial work under `app_user` in the same transaction pattern); the grants enforce which role can do what;
- the numeric rate-limit thresholds, window arithmetic, progressive delay formula or the shared unknown/known username behavior (tables exist; the Identity module enforces counts atomically); in particular the public privacy contact form's 5-per-address-per-hour limit and the `privacy.request.submit` audit insert are application work;
- calling `seed_builtin_categories(user_id)` at signup in the same transaction pattern as user creation, and mapping `SE134` if the user is missing; the database enforces the function's narrow grants, atomicity and idempotency;
- session idle/absolute expiry defaults (7 days / 30 days) and last-seen updates; the DB checks ordering only;
- lazy expiry checks on read and write for sessions, devices, reset requests, drafts and idempotency keys, so a missed purge on a sleeping host never serves stale rows;
- the atomic companion actions on device-reset completion, password change, recovery-code use and deletion request/cancel (password update, session/device revocation, code rotation, audit insert); the application must do these in the same transaction as the status UPDATE, under `app_auth`;
- checking the idempotency key **before** work, rejecting a different request hash with 409, replaying a stored result (with an empty body for 204 and `Idempotency-Replayed: true`), ignoring and deleting an expired row before reuse, re-checking the key once after a failed transaction, and taking no key on profile deletion or public/auth/security-credential endpoints. The database enforces uniqueness, the 7-day expiry formula, the 204/null-body rule and the 200–599 status range;
- the stored cross-currency effective-rate formula (`amount received / (amount sent - fee)` rounded half-up to 10 places);
- the reporting/valuation queries and rounding of converted totals (section 6 shows the SQL shapes; they are implemented in the Reporting/Budgeting modules);
- job scheduling, advisory-lock acquisition, journal object writes/read-back and external WORM retention;
- the deletion scan query and its multi-session race with cancellation: `guard_user` prevents cancelling after the effective time and `lifecycle_worker` can lock a due row `FOR UPDATE`, but the worker code must use that lock and insert the job only when the row is still due; `../../schema/tests/concurrency.js` exercises the lock-then-insert vs cancel race, the rollback variant, the cancel-before-grace variant and two workers scanning one due row on PostgreSQL 16 (section 7.4); the application worker still has to be implemented and tested against these rules;
- the allow-list of draft payload fields (payload is a JSON object of at most 16 KB; the API schema validates it and re-validates on posting);
- the retention purge schedules and one-run erasure sequence on infrequent schedules (the database only indexes the columns and restricts audit/job/privacy deletion);
- the daily/weekly/monthly reporting windows, the 90-day draft expiry computation (`updated_at + 90 days`), and the 48-hour/7-day reset windows as displayed values (the database computes and checks the reset window timestamps).

## 6. Queries

All examples run under `app_user` with `app.user_id` set, so RLS also filters by owner. The explicit `user_id` parameters are the repository filter, not the isolation boundary.

Account balance (one currency per ledger account):

```sql
SELECT COALESCE(SUM(p.amount), 0) AS balance
FROM postings p
JOIN transactions t ON t.id = p.transaction_id AND t.user_id = p.user_id
WHERE p.ledger_account_id = $1
  AND p.user_id = $2
  AND t.status = 'POSTED';
```

Category net expense for a period, including all subcategories when a parent category is given (pass NULL for an overall budget):

```sql
WITH RECURSIVE tree AS (
  SELECT id FROM categories WHERE id = $3 AND user_id = $2
  UNION
  SELECT c.id FROM categories c
  JOIN tree ON c.parent_id = tree.id
  WHERE c.user_id = $2
)
SELECT p.currency, t.effective_date, SUM(p.amount) AS net_expense
FROM postings p
JOIN transactions t ON t.id = p.transaction_id AND t.user_id = p.user_id
JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
JOIN categories c ON c.id = l.category_id AND c.user_id = p.user_id
WHERE p.user_id = $2
  AND t.status = 'POSTED'
  AND c.kind = 'EXPENSE'
  AND t.effective_date >= $4
  AND t.effective_date < $5
  AND ($3::uuid IS NULL OR l.category_id IN (SELECT id FROM tree))
GROUP BY p.currency, t.effective_date;
```

Refund and reversal postings are negative expense-category postings on their own effective date, so they net against the period they are dated in; a reversal keeps the original's effective date and therefore moves both the original expense and its reversal in the same period (reports also show the reversal's posting date). Income is excluded by `c.kind = 'EXPENSE'`; transfers and card repayments have no category postings.

Budget progress: group net expense by `(currency, effective_date)`, convert each day's currency total to `budgets.currency` at the rate selected for that effective date (manual wins on the same date), sum unrounded and round half-up once at the end. Missing rates leave that currency's contribution uncovered and flagged; no total is invented. Negative net spending displays as 0% progress; warning state is computed on the unrounded converted ratio (OK < 80%, NEAR 80% to < 100%, OVER ≥ 100%).

Rate lookup for a pair and date (the user's manual rate wins over a fetched rate on the same date; only the most recent date on or before the needed date is used, never a later date):

```sql
SELECT rate, rate_date, source
FROM exchange_rates
WHERE base = $1 AND quote = $2 AND rate_date <= $3
  AND (user_id = $4 OR user_id IS NULL)
ORDER BY rate_date DESC, (user_id IS NOT NULL) DESC, fetched_at DESC
LIMIT 1;
```

History search (literal, escaped substring; cursor order matches `transactions_effective_date`; the API additionally allows filters on type, account, category subtree, tag, currency and amount range by joining postings/ledger accounts):

```sql
SELECT t.id, t.type, t.effective_date, t.posted_at, t.payee
FROM transactions t
WHERE t.user_id = $1
  AND t.status = 'POSTED'
  AND t.type = COALESCE($2, t.type)
  AND t.effective_date >= COALESCE($3::date, DATE '2000-01-01')
  AND t.effective_date <= COALESCE($4::date, CURRENT_DATE)
  AND ($5::text IS NULL OR
       COALESCE(t.payee, '') ILIKE '%' || $5 || '%' ESCAPE '\' OR
       COALESCE(t.notes, '') ILIKE '%' || $5 || '%' ESCAPE '\')
  AND ($6::date IS NULL OR (t.effective_date, t.posted_at, t.id) < ($6::date, $7::timestamptz, $8::uuid))
ORDER BY t.effective_date DESC, t.posted_at DESC, t.id DESC
LIMIT $9;
```

where the API binds `$5` after NFC normalization, trimming and escaping `\`, `%` and `_`; the query wraps the bound literal in `%...%` for `ILIKE ... ESCAPE '\'`. This snippet shows the payee and notes match only; the full search contract in `docs/planning/03-System-Architecture.md` section 6.4 also matches category and tag names (with the same escaped pattern) and adds account, category-tree, tag, currency and amount-range filters by joining `ledger_accounts`, `postings`, `categories` and `transaction_tags`. The API validates `limit` (1–100) and rejects invalid cursors or date bounds.

Indexes and unique constraints present in Appendix A (beyond ordinary primary keys):

- `users`: unique `users_username_lower_key (lower(username))`.
- `accounts`: unique `(user_id, id)`, `(user_id, id, currency)`.
- `categories`: unique `(user_id, id)`; unique `categories_unique_name (user_id, parent_id, name, kind)` `NULLS NOT DISTINCT`; unique partial `categories_system_key (user_id, system_key) WHERE system_key IS NOT NULL`.
- `tags`: unique `(user_id, id)`; unique `(user_id, name)`.
- `ledger_accounts`: unique `(user_id, id)`, `(user_id, id, currency)`; partial unique `ledger_per_account (account_id)`, `ledger_per_category (user_id, category_id, currency)`, `ledger_per_system (user_id, system_code, currency)`.
- `transactions`: unique `(user_id, id)`; partial unique `one_reversal (user_id, original_transaction_id) WHERE type = 'REVERSAL' AND status = 'POSTED'`; partial unique `transactions_correction_role_key (user_id, correction_id, correction_role)`; index `transactions_effective_date (user_id, effective_date, posted_at DESC, id DESC)`; partial index `transactions_correction (user_id, correction_id)`.
- `transaction_drafts`: unique `(user_id, id)`; index `transaction_drafts_updated_at (updated_at)`.
- `postings`: indexes `postings_ledger_account (user_id, ledger_account_id)` and `postings_transaction (user_id, transaction_id)`.
- `budgets`: unique `one_budget (user_id, month, category_id)` `NULLS NOT DISTINCT`.
- `exchange_rates`: partial unique `exchange_rates_manual_key (user_id, base, quote, rate_date) WHERE source = 'MANUAL'`; partial unique `exchange_rates_fetched_key (base, quote, rate_date, source) WHERE user_id IS NULL`.
- `idempotency_keys`: index `idempotency_expiry (expires_at)`.
- `sessions`: unique `token_hash`; unique `(user_id, id)`; index `sessions_user_expiry (user_id, expires_at)`.
- `trusted_devices`: unique `token_hash`; unique `(user_id, id)`; index `trusted_devices_user_expiry (user_id, expires_at)`.
- `recovery_codes`: unique `recovery_codes_user_hash_key (user_id, code_hash)`; partial index `recovery_codes_active (user_id) WHERE revoked_at IS NULL`.
- `device_reset_requests`: partial unique `one_open_device_reset (user_id) WHERE status = 'PENDING'`; index `device_reset_requests_status (status, expires_at)`.
- `corrections`: unique `(user_id, id)`; unique `one_correction_per_reversal (reversal_transaction_id)`; unique `one_correction_per_replacement (replacement_transaction_id)`.
- `audit_events`: index `audit_events_occurred_at (occurred_at)`.
- `privacy_requests`: primary key `id`; index `privacy_requests_expiry (expires_at)`.
- `erasure_jobs`: index `erasure_jobs_state (state, updated_at)`.
- `job_runs`: index `job_runs_heartbeat (heartbeat_at)`.
- `recovery_code_attempts`: indexes `recovery_code_attempts_username (username_hash, attempted_at)` and `recovery_code_attempts_address (address_hash, attempted_at)`.
- `sign_in_attempt_buckets`: index `sign_in_attempt_buckets_last (last_failed_at)`.
- `transaction_tags`: primary key `(transaction_id, tag_id)`.
- `idempotency_keys`, `auth_rate_limits`, `audit_event_types`, `audit_metadata_keys`, `currencies`, `job_runs`, `erasure_jobs` and `sign_in_attempt_buckets` use their primary keys as listed in section 3; `postings`, `exchange_rates`, `audit_events`, `recovery_codes` and `recovery_code_attempts` also have a primary-key index on `id`.

### 6.1 Idempotency protocol

The 28 starred operations in `docs/planning/07-API-Contract.md` require `Idempotency-Key`. Scope is the server-owned operation name and the request hash covers method, path and canonical body. `idempotency_keys` is checked **first** under `app_user`, before any business work. A matching unexpired row returns its stored status and body (with no body for a 204 row, whose `response_body` is NULL) and `Idempotency-Replayed: true`; a different `request_hash` returns 409 Conflict. An expired row is ignored and deleted before reuse. Otherwise the key row is written as the last statement of the business transaction. A concurrent duplicate fails the primary key, rolling back the duplicate's business work; the API then reads the committed row and compares `request_hash`. If the transaction fails for any other reason, it looks the key up once more before returning the error, since a concurrent duplicate may have won. Rows expire after 7 days and are purged by `lifecycle_worker`. `resource_id` holds the created or affected resource (for a correction, the correction ID; the response body carries both resulting transaction IDs). The same key string may be used in another scope (for example `transactions.create` and `budgets.create`) because scope is part of the key. Profile deletion, public, auth and security-credential endpoints require no key.

## 7. Deletion, retention, migrations and tests

### 7.1 Deletion and restore

- Erasure runs only through the `eraser` role calling `erase_user_data(user_id)` for a `JOURNALED` job. The function deletes children in foreign-key order, scrubs audit actor/target identity, deletes the user and marks the job `DB_ERASED` atomically. It does not touch `privacy_requests`, which is not user-owned; that table is purged separately after 12 months.
- The external journal object (`{userId, erasedAt, version}`), WORM retention and read-back acknowledgement are owned by `lifecycle_worker` and the storage provider. The database enforces the job state order; it cannot prove the object exists.
- After any backup or point-in-time restore, the restored instance is isolated and cannot serve traffic until every external journal entry is re-applied: missing `users` are ignored for an already complete job; if the profile is present, a job is recreated through the pending/journaled states with the existing journal version, `erase_user_data` runs under `eraser`, and acknowledgement finishes. The zero-residual check is a release gate.
- A completed erasure job may be deleted by `lifecycle_worker` only after `journal_acked_at` is at least 35 days old; the external journal object has the same 35-day lifetime.

### 7.2 Retention schedule

| Data | Retention | Owner |
|---|---|---|
| Sessions, trusted devices (expired or revoked), device reset requests (closed) | Purged within 30 days after expiry/closure | `lifecycle_worker` |
| Sign-in delay buckets, recovery-code attempts, auth rate limits | Purged after 30 days (sign-in buckets also after 30 minutes idle) | `lifecycle_worker` |
| Idempotency keys | 7 days after creation | `lifecycle_worker` |
| Transaction drafts | 90 days after `updated_at` (expired drafts) | `lifecycle_worker` |
| Audit events | 12 months | `audit_maintenance` |
| Privacy requests | 12 months after `created_at` | `lifecycle_worker` |
| Erasure jobs | 35 days after `journal_acked_at` (COMPLETE only) | `lifecycle_worker` |
| External erasure journal object | 35 days retention | Object Lock + lifecycle |
| Daily backups | 30 days | Provider |
| PITR WAL | 7 days | Provider |
| Everything else user-owned | Until erasure or profile deletion | `eraser` |

### 7.3 Migrations

Prisma manages application models and straightforward tables; hand-written SQL migrations must add and version the DDL that Prisma's schema language cannot express: composite ownership foreign keys, deferred constraints and the deferred `corrections_validate` trigger, functions and triggers, partial and `NULLS NOT DISTINCT` unique indexes, RLS policies and role grants. The combined schema is `../../schema/seer-v0.2.sql` (Appendix A), in three commented parts: tables, trigger functions, and roles/RLS with the erasure function. Any change to a trigger, constraint, function or policy requires the full suite below plus the PostgreSQL 16 CI run and a security review of grants.

### 7.4 Tests: what was actually executed

Executed locally on 27 December 2026.

**Single-connection suite (PGlite and PostgreSQL 16).**

- Harness: `../../schema/tests/run.js` loads `../../schema/seer-v0.2.sql` and runs 187 assertions, using transactions and `SET ROLE` + `SET app.user_id` for role/RLS checks. Without `DATABASE_URL` it runs in PGlite; with `DATABASE_URL` it runs the identical assertions through `pg` against the target server.
- PGlite 0.6.4 (`PostgreSQL 19.0 (PGlite 0.6.4) on wasm32-unknown-emscripten`): **187 passed, 0 failed** — 75 accepted flows, 112 expected rejections. Output: `../../schema/tests/test-output.txt`.
- PostgreSQL 16.16 (official `postgres:16` Docker image, Debian, aarch64, run locally with Docker Desktop): **187 passed, 0 failed** — the same 75 accepted flows and 112 rejections. Output: `../../schema/tests/test-output-pg16.txt`.
- Each suite loads the schema into an empty database. Role names are cluster-wide, so the two suites run in separate fresh `postgres:16` containers/clusters; two databases in one cluster cannot both execute `CREATE ROLE`.
- Local rerun helper: `../../schema/tests/run-pg16-docker.sh [all|schema|concurrency]` starts a fresh `postgres:16` container per suite, runs it with `DATABASE_URL`, and removes the container afterwards. `../../schema/package.json` lists `@electric-sql/pglite` and `pg` with scripts `test` (PGlite), `test:pg` (PostgreSQL via `DATABASE_URL`) and `test:concurrency`.

**Multi-session concurrency and isolation suite (PostgreSQL 16 only).**

- Harness: `../../schema/tests/concurrency.js` (requires `DATABASE_URL` and an empty database; loads the schema itself). It opens two or three connections and polls `pg_stat_activity` until one backend is actually blocked on a lock before releasing the other, so each race is deterministic rather than timing-based.
- Result on PostgreSQL 16.16: **16 passed, 0 failed**. Output: `../../schema/tests/test-output-pg16-concurrency.txt`.
- Checks exercised:
  1. Two simultaneous posted reversals of one expense: one commits; the other is rejected (guard and/or `one_reversal` unique index).
  2. Two simultaneous linked refunds of 600 each on a 1000 purchase: one commits; the other is rejected by the per-category remaining-amount cap after waiting on the original's `FOR UPDATE` lock.
  3. A posting commits before an archive attempt: the archive is rejected because the balance is non-zero.
  4. An archive commits before a waiting posting: the posting is rejected as archived after the posting trigger's `FOR SHARE` lock is released.
  5. A correction racing a standalone reversal of the same original: the correction commits (reversal + replacement); the standalone reversal is rejected.
  6. Two concurrent inserts with the same `(user, scope, key)` idempotency key: one commits; the other fails with SQLSTATE 23505, and the stored hash is the winner's.
  7. Two simultaneous device-reset completions: exactly one conditional update returns the row and revokes sessions, trusted devices and recovery codes; the other updates zero rows.
  8. Device-reset completion racing cancellation by a pre-existing reauthenticated session: completion wins; cancellation updates zero rows.
  9. `lifecycle_worker` locks a due `users` row and inserts the `JOURNAL_PENDING` job; a concurrent `app_auth` cancellation blocks on that lock and is refused by `guard_user`'s current-clock check after the worker commits.
  10. Same as 9 but the worker rolls back without inserting a job: the waiting cancellation is still refused because the grace period has ended (`clock_timestamp()` check).
  11. `app_auth` cancels a deletion before the grace ends; after the effective time passes, the worker scan finds no due row and no job is created.
  12. Two workers scanning the same due row with `FOR UPDATE SKIP LOCKED`: the second claims zero rows.
  13. Journal acknowledgement racing a worker purge: acknowledgement commits `COMPLETE` with a fresh `journal_acked_at`; the waiting purge cannot delete the job.
  14. Two `lifecycle_worker` sessions purging the same 36-day-old acknowledged job: one deletes it, the other deletes zero rows.
  15. Per-transaction RLS context (`SET LOCAL ROLE app_user` + `SET LOCAL app.user_id`) on a reused connection: a later transaction without `app.user_id` sees zero tenant rows; two simultaneous sessions for different users each see only their own account.
  16. Role boundaries: all five NOLOGIN roles are non-superuser, only `app_auth`, `lifecycle_worker`, `eraser` and `audit_maintenance` have `BYPASSRLS`, no role is a member of another, and a non-superuser login that is a member of `app_user` only cannot `SET ROLE` to the other four.

The concurrency suite complements but does not replace the 187 assertions: it exercises a focused set of paths to prove lock ordering.

What the 187 assertions cover:

- **Valid flows:** opening balances in LKR and USD; credit-card negative opening debt; income; expense; split-category expense; same-currency transfer with fee; cross-currency transfer with fee and both clearing currencies; multi-currency reversal of a cross-currency transfer; ordinary reversal; partial linked refunds per category, dated on or after the purchase; reversal of a linked refund and re-refund; unlinked refund; correction with reversal and replacement; optional card credit limit and due day (both may be omitted); archiving/unarchiving a zero-balance account; archiving a subcategory and a parent; linked refund into an archived original category; tag archive and unused tag delete; manual and global exchange rates; scoped idempotency keys including a 204 null body and deletion of an expired key; audit insert; trusted device; device reset lifecycle; account creation creating its ledger; draft payload storage; seeded currencies and built-in categories; privacy request submit and expired purge.
- **Posting and numeric rules:** unbalanced/zero/over-bound postings, raw strings with excess decimal places (LKR, JPY, trailing zeros), non-mirroring reversal, wrong dates, wrong signs or categories for income/expense, same-currency transfer with two destinations or FX fields, cross-currency transfer missing FX fields or charging a fee in the destination currency, second reversal of the same original, reversal copying wrong FX fields, reversal of a reversal, refund caps per category (not per total), linked refund dated before the purchase, refund in another currency, refund against a category absent from the purchase, refund of a reversed purchase, reversal of a purchase with an unreversed refund, unlinked refund without expense category, second opening balance on one account, positive card opening balance.
- **Corrections:** atomic posting of reversal and replacement; wrong replacement type; correction pointing at a reversal; replacement being a reversal; corrected original cannot be reversed again.
- **Lifecycle:** account type/currency immutability, optional card fields and rejection of card fields on non-cards, archived-account and archived-category posting rejection, budget read-only for an archived category, category kind change blocked by budget/ledger/children, category cycle and kind mismatch, used tag cannot be renamed or deleted, posted tags immutable, tag archive cannot be attached, account/category/tag deletion rules. Built-in categories: only `app_auth` may call seeding; seeding is idempotent and creates 15 categories; `app_user` cannot create built-ins directly; Bank charges cannot be renamed, archived, reparented or deleted; another user's built-ins stay hidden by RLS.
- **Budgets and rates:** duplicate overall budget, income-category budget, bad scale, non-positive limit; rate pair/positivity/ownership checks; manual vs fetched uniqueness; `app_user` sees global plus own manual rates only and cannot insert fetched rates.
- **Idempotency:** same key in two scopes allowed; duplicate `(user, scope, key)` rejected; a 204 row requires a NULL body, non-204 rows require an object body; `app_user` can delete an expired key before reuse; `transactions` has no idempotency columns.
- **Audit:** allowed scalar metadata accepted; unlisted key, nested value, >100-character string, unregistered action/target pair rejected; direct UPDATE/DELETE rejected; `audit_maintenance` cannot delete rows younger than 12 months and can delete rows older than 12 months.
- **Roles and RLS:** `app_user` sees only its own accounts and sessions, cannot update or insert rows for another user, cannot read audit history, erasure jobs or privacy requests, cannot TRUNCATE, cannot select `password_hash` or change it, cannot update sessions/credentials or deletion fields, and can insert an audit event only with itself as actor; `app_auth` can look up users and submit privacy requests but cannot read accounts or financial tables; `app_user` can update its own settings; `app_user` cannot call `seed_builtin_categories` or `erase_user_data`; `audit_maintenance` and `lifecycle_worker` deletion windows; `lifecycle_worker` cannot purge a completed job younger than 35 days.
- **Privacy requests:** `app_auth` inserts; `app_user` cannot insert or read; UPDATE is rejected; an unexpired row cannot be deleted; `lifecycle_worker` purges an expired row.
- **Deletion fields and worker locking:** `app_auth` sets its own paired deletion fields and cancels before the effective time; `app_user` is denied on deletion fields; clearing only one field is rejected; a pending deletion time cannot be moved; cancellation after the effective time is rejected; `lifecycle_worker` can lock a due user row `FOR UPDATE` and insert a `JOURNAL_PENDING` job; `lifecycle_worker` cannot modify deletion fields.
- **Device reset:** session expiry ordering; one pending request per user; completion before 48 hours rejected; cancellation by a later-created or unauthenticated session rejected; cancellation by a pre-existing reauthenticated session accepted; completion after the wait; expiry transition and completion of an expired request rejected.
- **Erasure:** missing/incorrect job state refuses; `eraser` erases a journaled profile, deletes all owned rows, scrubs actor and target identity, marks `DB_ERASED`; a second call fails; `eraser` cannot rewrite audit action; job cannot skip `JOURNALED`; owner connection cannot delete the job; worker can delete only a COMPLETE job older than 35 days.

What the local suites do **not** cover (must be added before release):

- **CI execution.** The PostgreSQL 16 runs above were local Docker runs, not CI. There is no repository/CI pipeline yet; CI must pin the `postgres:16` image and run `run.js` with `DATABASE_URL` and `concurrency.js`, each on its own fresh container/cluster, on every change.
- **Application-level behaviour:** Argon2id parameters and concurrency cap, browser CSRF/CSP/cookie tests, HMAC-derived CSRF and in-place token rotation, check-first idempotency replay and expired-key deletion, lazy expiry under sleeping hosting, rate-limit matrices including the privacy contact form, token hashing, session idle/absolute expiry jobs, retention purge timing, draft payload validation and posting, history search/cursor, report/budget arithmetic, CSV injection guarding, cross-user API tests and the break-glass process.
- **External systems:** WORM Object Lock put/read-back, backup and point-in-time restore with journal reconciliation, provider rate fetching, browser security headers, load and accessibility tests. The local suites prove database state, lock ordering and role enforcement only, not the application built on top.
- **Wider concurrency coverage:** the 16 multi-session checks cover the named races with direct SQL; the implemented Posting Engine, API and worker must rerun them and add their own concurrent request tests (M0/M2).

Every rule in sections 4 and 5 needs a test that tries to break it, plus valid-flow tests so a trigger does not block legitimate refunds, cross-currency transfers, corrections or reversals after refunds are reversed.

## Appendix A: Core DDL

The appendix below is the exact SQL file loaded by `../../schema/tests/run.js` (`../../schema/seer-v0.2.sql`) at the time of the 187/187 local runs on PGlite and PostgreSQL 16.16, in three parts: tables, triggers, roles/RLS. The schema was not changed by the PostgreSQL 16 verification.

```sql
-- Seer V0.2 core schema (tables; roles/RLS in part3)

CREATE TABLE currencies (
  code char(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  decimal_places smallint NOT NULL CHECK (decimal_places BETWEEN 0 AND 4)
);
INSERT INTO currencies (code, decimal_places) VALUES
  ('LKR', 2), ('USD', 2), ('EUR', 2), ('GBP', 2), ('INR', 2),
  ('AUD', 2), ('JPY', 0), ('SGD', 2), ('AED', 2), ('CAD', 2);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL CHECK (
    username ~ '^[A-Za-z][A-Za-z0-9_-]{2,31}$'
    AND lower(username) NOT IN (
      'admin','administrator','support','root','system','seer','api','auth',
      'login','signup','recovery','profile','settings','help','security','billing')
  ),
  password_hash text NOT NULL,
  reporting_currency char(3) NOT NULL REFERENCES currencies(code),
  time_zone text NOT NULL DEFAULT 'UTC',
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(preferences) = 'object' AND pg_column_size(preferences) <= 8192),
  adult_attested_at timestamptz NOT NULL,
  terms_version text NOT NULL CHECK (char_length(terms_version) BETWEEN 1 AND 32),
  privacy_notice_version text NOT NULL CHECK (char_length(privacy_notice_version) BETWEEN 1 AND 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  deletion_requested_at timestamptz,
  deletion_effective_at timestamptz,
  CONSTRAINT users_deletion_pair CHECK (
    (deletion_requested_at IS NULL) = (deletion_effective_at IS NULL)),
  CONSTRAINT users_deletion_grace CHECK (
    deletion_effective_at IS NULL OR deletion_effective_at = deletion_requested_at + interval '30 days')
);
CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username));

-- Unknown and known usernames share one source-bound delay state.
CREATE TABLE sign_in_attempt_buckets (
  username_hash bytea NOT NULL,
  address_hash bytea NOT NULL,
  failed_logins integer NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  last_failed_at timestamptz,
  next_allowed_at timestamptz,
  PRIMARY KEY (username_hash, address_hash)
);
CREATE INDEX sign_in_attempt_buckets_last ON sign_in_attempt_buckets (last_failed_at);

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('CASH', 'BANK', 'EWALLET', 'CARD')),
  currency char(3) NOT NULL REFERENCES currencies(code),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  description text CHECK (description IS NULL OR char_length(description) <= 500),
  withdrawal_fee numeric CHECK (
    withdrawal_fee IS NULL OR (withdrawal_fee >= 0 AND abs(withdrawal_fee) < 1000000000000000 AND scale(withdrawal_fee) <= 18)),
  credit_limit numeric CHECK (
    credit_limit IS NULL OR (credit_limit > 0 AND abs(credit_limit) < 1000000000000000 AND scale(credit_limit) <= 18)),
  due_day smallint CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31),
  CONSTRAINT accounts_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT accounts_user_id_id_currency_key UNIQUE (user_id, id, currency),
  CONSTRAINT accounts_fee_only_bank CHECK (
    (type = 'BANK' AND withdrawal_fee IS NOT NULL)
    OR (type <> 'BANK' AND withdrawal_fee IS NULL)),
  CONSTRAINT accounts_card_fields CHECK (
    type = 'CARD'
    OR (type <> 'CARD' AND credit_limit IS NULL AND due_day IS NULL))
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('INCOME', 'EXPENSE')),
  parent_id uuid,
  archived_at timestamptz,
  system_key text CHECK (system_key IS NULL OR system_key ~ '^(income|expense)_[a-z_]+$'),
  CONSTRAINT categories_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT categories_parent_fk FOREIGN KEY (user_id, parent_id)
    REFERENCES categories (user_id, id),
  CONSTRAINT categories_parent_not_self CHECK (parent_id IS NULL OR parent_id <> id),
  CONSTRAINT categories_system_key_kind CHECK (
    system_key IS NULL
    OR (system_key LIKE 'income_%' AND kind = 'INCOME')
    OR (system_key LIKE 'expense_%' AND kind = 'EXPENSE')),
  CONSTRAINT categories_system_key_root CHECK (system_key IS NULL OR parent_id IS NULL)
);
CREATE UNIQUE INDEX categories_unique_name ON categories (user_id, parent_id, name, kind) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX categories_system_key ON categories (user_id, system_key) WHERE system_key IS NOT NULL;

CREATE TABLE tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  archived_at timestamptz,
  CONSTRAINT tags_user_id_id_key UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX tags_unique_name ON tags (user_id, name);

CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ACCOUNT', 'CATEGORY', 'SYSTEM')),
  currency char(3) NOT NULL REFERENCES currencies(code),
  account_id uuid,
  category_id uuid,
  system_code text CHECK (system_code IN ('OPENING_EQUITY', 'FX_CLEARING')),
  CONSTRAINT ledger_accounts_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT ledger_accounts_user_id_id_currency_key UNIQUE (user_id, id, currency),
  CONSTRAINT ledger_accounts_one_owner CHECK (num_nonnulls(account_id, category_id, system_code) = 1),
  CONSTRAINT ledger_accounts_kind_matches CHECK (
    (kind = 'ACCOUNT' AND account_id IS NOT NULL)
    OR (kind = 'CATEGORY' AND category_id IS NOT NULL)
    OR (kind = 'SYSTEM' AND system_code IS NOT NULL)),
  CONSTRAINT ledger_accounts_account_fk FOREIGN KEY (user_id, account_id, currency)
    REFERENCES accounts (user_id, id, currency) ON DELETE CASCADE,
  CONSTRAINT ledger_accounts_category_fk FOREIGN KEY (user_id, category_id)
    REFERENCES categories (user_id, id)
);
CREATE UNIQUE INDEX ledger_per_account ON ledger_accounts (account_id) WHERE account_id IS NOT NULL;
CREATE UNIQUE INDEX ledger_per_category ON ledger_accounts (user_id, category_id, currency) WHERE category_id IS NOT NULL;
CREATE UNIQUE INDEX ledger_per_system ON ledger_accounts (user_id, system_code, currency) WHERE system_code IS NOT NULL;

CREATE TABLE transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('OPENING_BALANCE', 'INCOME', 'EXPENSE', 'TRANSFER', 'REFUND', 'REVERSAL')),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
  effective_date date NOT NULL,
  posted_at timestamptz,
  correction_id uuid,
  correction_role text CHECK (correction_role IN ('REVERSAL', 'REPLACEMENT')),
  original_transaction_id uuid,
  payee text CHECK (payee IS NULL OR char_length(payee) <= 120),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 1000),
  fx_rate numeric CHECK (fx_rate IS NULL OR (fx_rate > 0 AND fx_rate < 1000000000000000 AND scale(fx_rate) <= 10)),
  fx_rate_date date,
  fx_rate_source text CHECK (fx_rate_source IS NULL OR char_length(fx_rate_source) BETWEEN 1 AND 50),
  CONSTRAINT transactions_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT transactions_original_fk FOREIGN KEY (user_id, original_transaction_id)
    REFERENCES transactions (user_id, id),
  CONSTRAINT transactions_original_not_self CHECK (original_transaction_id IS NULL OR original_transaction_id <> id),
  CONSTRAINT transactions_original_link CHECK (
    (type = 'REVERSAL' AND original_transaction_id IS NOT NULL)
    OR (type = 'REFUND')
    OR (type IN ('OPENING_BALANCE', 'INCOME', 'EXPENSE', 'TRANSFER') AND original_transaction_id IS NULL)),
  CONSTRAINT transactions_fx_complete CHECK (
    (fx_rate IS NULL AND fx_rate_date IS NULL AND fx_rate_source IS NULL)
    OR (fx_rate IS NOT NULL AND fx_rate > 0 AND fx_rate_date IS NOT NULL AND fx_rate_source IS NOT NULL)),
  CONSTRAINT transactions_posted_fields CHECK (
    (status = 'DRAFT' AND posted_at IS NULL)
    OR (status = 'POSTED' AND posted_at IS NOT NULL)),
  CONSTRAINT transactions_correction_pair CHECK (
    (correction_id IS NULL) = (correction_role IS NULL)),
  CONSTRAINT transactions_correction_role CHECK (
    (correction_role IS DISTINCT FROM 'REVERSAL' OR type = 'REVERSAL')
    AND (correction_role IS DISTINCT FROM 'REPLACEMENT' OR type <> 'REVERSAL'))
);
CREATE UNIQUE INDEX one_reversal ON transactions (user_id, original_transaction_id)
  WHERE type = 'REVERSAL' AND status = 'POSTED';
CREATE INDEX transactions_effective_date ON transactions (user_id, effective_date, posted_at DESC, id DESC);

CREATE TABLE transaction_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 16384),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transaction_drafts_user_id_id_key UNIQUE (user_id, id)
);
CREATE INDEX transaction_drafts_updated_at ON transaction_drafts (updated_at);

CREATE TABLE postings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  ledger_account_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount <> 0 AND abs(amount) < 1000000000000000 AND scale(amount) <= 18),
  currency char(3) NOT NULL REFERENCES currencies(code),
  CONSTRAINT postings_transaction_fk FOREIGN KEY (user_id, transaction_id)
    REFERENCES transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT postings_ledger_fk FOREIGN KEY (user_id, ledger_account_id, currency)
    REFERENCES ledger_accounts (user_id, id, currency)
);
CREATE INDEX postings_ledger_account ON postings (user_id, ledger_account_id);
CREATE INDEX postings_transaction ON postings (user_id, transaction_id);

CREATE TABLE transaction_tags (
  user_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  PRIMARY KEY (transaction_id, tag_id),
  CONSTRAINT transaction_tags_transaction_fk FOREIGN KEY (user_id, transaction_id)
    REFERENCES transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT transaction_tags_tag_fk FOREIGN KEY (user_id, tag_id)
    REFERENCES tags (user_id, id)
);

CREATE TABLE budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id uuid,
  month date NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
  limit_amount numeric NOT NULL CHECK (limit_amount > 0 AND abs(limit_amount) < 1000000000000000 AND scale(limit_amount) <= 18),
  currency char(3) NOT NULL REFERENCES currencies(code),
  CONSTRAINT budgets_category_fk FOREIGN KEY (user_id, category_id)
    REFERENCES categories (user_id, id)
);
CREATE UNIQUE INDEX one_budget ON budgets (user_id, month, category_id) NULLS NOT DISTINCT;

CREATE TABLE exchange_rates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  base char(3) NOT NULL REFERENCES currencies(code),
  quote char(3) NOT NULL REFERENCES currencies(code),
  rate_date date NOT NULL CHECK (rate_date BETWEEN DATE '2000-01-01' AND current_date + 1),
  rate numeric NOT NULL CHECK (rate > 0 AND rate < 1000000000000000 AND scale(rate) <= 10),
  source text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 50),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exchange_rates_pair CHECK (base <> quote),
  CONSTRAINT exchange_rates_manual_owner CHECK ((source = 'MANUAL') = (user_id IS NOT NULL))
);
CREATE UNIQUE INDEX exchange_rates_manual_key ON exchange_rates (user_id, base, quote, rate_date) WHERE source = 'MANUAL';
CREATE UNIQUE INDEX exchange_rates_fetched_key ON exchange_rates (base, quote, rate_date, source) WHERE user_id IS NULL;

CREATE TABLE idempotency_keys (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (char_length(scope) BETWEEN 1 AND 100),
  key text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 200),
  request_hash bytea NOT NULL,
  response_status smallint NOT NULL CHECK (response_status BETWEEN 200 AND 599),
  resource_id uuid,
  response_body jsonb CHECK (
    (response_status = 204 AND response_body IS NULL)
    OR (response_status <> 204 AND response_body IS NOT NULL
        AND jsonb_typeof(response_body) = 'object' AND pg_column_size(response_body) <= 16384)),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  PRIMARY KEY (user_id, scope, key),
  CONSTRAINT idempotency_expiry_rule CHECK (expires_at = created_at + interval '7 days')
);
CREATE INDEX idempotency_expiry ON idempotency_keys (expires_at);

CREATE TABLE audit_metadata_keys (
  key text PRIMARY KEY CHECK (key ~ '^[a-z_]+$')
);

CREATE TABLE audit_event_types (
  action text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.-]{2,63}$'),
  target_type text NOT NULL CHECK (target_type ~ '^[a-z][a-z0-9_.-]{2,39}$'),
  PRIMARY KEY (action, target_type)
);
INSERT INTO audit_event_types (action, target_type) VALUES
  ('auth.signup', 'user'), ('auth.signin.success', 'session'),
  ('auth.signin.failure', 'user'), ('auth.signin.delayed', 'user'),
  ('auth.signout', 'session'), ('auth.password.change', 'user'),
  ('auth.password.reauth.failure', 'session'), ('auth.recovery_code.use', 'user'),
  ('auth.recovery_code.regenerate', 'user'), ('auth.recovery_code.failure', 'user'),
  ('auth.trusted_device.create', 'trusted_device'), ('auth.trusted_device.revoke', 'trusted_device'),
  ('auth.device_reset.request', 'device_reset_request'), ('auth.device_reset.cancel', 'device_reset_request'),
  ('auth.device_reset.complete', 'device_reset_request'), ('auth.device_reset.expire', 'device_reset_request'),
  ('auth.session.revoke', 'session'), ('auth.session.expire', 'session'),
  ('ledger.account.create', 'account'), ('ledger.account.update', 'account'),
  ('ledger.account.archive', 'account'), ('ledger.account.delete', 'account'),
  ('ledger.category.create', 'category'), ('ledger.category.update', 'category'),
  ('ledger.category.archive', 'category'), ('ledger.category.delete', 'category'),
  ('ledger.tag.create', 'tag'), ('ledger.tag.update', 'tag'),
  ('ledger.tag.archive', 'tag'), ('ledger.tag.delete', 'tag'),
  ('ledger.transaction.post', 'transaction'), ('ledger.transaction.correct', 'transaction'),
  ('ledger.transaction.refund', 'transaction'), ('ledger.draft.create', 'transaction_draft'),
  ('ledger.draft.update', 'transaction_draft'), ('ledger.draft.delete', 'transaction_draft'),
  ('ledger.draft.post', 'transaction_draft'), ('budget.create', 'budget'),
  ('budget.update', 'budget'), ('budget.delete', 'budget'),
  ('rate.manual.create', 'exchange_rate'), ('rate.manual.delete', 'exchange_rate'),
  ('privacy.export', 'user'), ('privacy.deletion.request', 'user'),
  ('privacy.deletion.cancel', 'user'), ('privacy.erasure.complete', 'erasure_job'),
  ('privacy.request.submit', 'privacy_request'),
  ('ops.break_glass.access', 'user'), ('ops.job.failure', 'job_run'),
  ('ops.backup.restore', 'erasure_job');

CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 100),
  target_type text NOT NULL CHECK (char_length(target_type) BETWEEN 1 AND 50),
  target_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE', 'DENIED')),
  request_id uuid,
  address_hash bytea,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object' AND pg_column_size(metadata) <= 2048),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_events_type_fk FOREIGN KEY (action, target_type)
    REFERENCES audit_event_types (action, target_type)
);
CREATE INDEX audit_events_occurred_at ON audit_events (occurred_at);

CREATE TABLE recovery_codes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT recovery_codes_user_hash_key UNIQUE (user_id, code_hash),
  CONSTRAINT recovery_codes_used_or_revoked CHECK (NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX recovery_codes_active ON recovery_codes (user_id) WHERE revoked_at IS NULL;

CREATE TABLE trusted_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  platform text NOT NULL CHECK (char_length(platform) BETWEEN 1 AND 100),
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT trusted_devices_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT trusted_devices_expiry_after_creation CHECK (expires_at > created_at)
);
CREATE INDEX trusted_devices_user_expiry ON trusted_devices (user_id, expires_at);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid,
  token_hash bytea NOT NULL UNIQUE,
  csrf_token_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  reauthenticated_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT sessions_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT sessions_device_fk FOREIGN KEY (user_id, device_id)
    REFERENCES trusted_devices (user_id, id) ON DELETE SET NULL (device_id),
  CONSTRAINT sessions_expiry_order CHECK (expires_at <= absolute_expires_at),
  CONSTRAINT sessions_absolute_after_creation CHECK (absolute_expires_at > created_at)
);
CREATE INDEX sessions_user_expiry ON sessions (user_id, expires_at);

CREATE TABLE device_reset_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  effective_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IN ('REAUTH_SESSION', 'PASSWORD_SIGNIN', 'RECOVERY_CODE')),
  cancelled_by_session_id uuid,
  CONSTRAINT device_reset_device_fk FOREIGN KEY (user_id, device_id)
    REFERENCES trusted_devices (user_id, id) ON DELETE CASCADE,
  CONSTRAINT device_reset_session_fk FOREIGN KEY (user_id, cancelled_by_session_id)
    REFERENCES sessions (user_id, id) ON DELETE SET NULL (cancelled_by_session_id),
  CONSTRAINT device_reset_wait CHECK (effective_at = created_at + interval '48 hours'),
  CONSTRAINT device_reset_expiry CHECK (expires_at = effective_at + interval '7 days'),
  CONSTRAINT device_reset_completed_fields CHECK (
    (status = 'COMPLETED' AND completed_at IS NOT NULL)
    OR (status <> 'COMPLETED' AND completed_at IS NULL)),
  CONSTRAINT device_reset_cancelled_fields CHECK (
    (status = 'CANCELLED' AND cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL
      AND ((cancel_reason = 'REAUTH_SESSION' AND cancelled_by_session_id IS NOT NULL)
        OR (cancel_reason IN ('PASSWORD_SIGNIN', 'RECOVERY_CODE') AND cancelled_by_session_id IS NULL)))
    OR (status <> 'CANCELLED' AND cancelled_at IS NULL AND cancel_reason IS NULL AND cancelled_by_session_id IS NULL))
);
CREATE UNIQUE INDEX one_open_device_reset ON device_reset_requests (user_id) WHERE status = 'PENDING';
CREATE INDEX device_reset_requests_status ON device_reset_requests (status, expires_at);

CREATE TABLE recovery_code_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username_hash bytea NOT NULL,
  address_hash bytea NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_code_attempts_username ON recovery_code_attempts (username_hash, attempted_at);
CREATE INDEX recovery_code_attempts_address ON recovery_code_attempts (address_hash, attempted_at);

CREATE TABLE auth_rate_limits (
  scope text NOT NULL,
  key_hash bytea NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  blocked_until timestamptz,
  PRIMARY KEY (scope, key_hash, window_start)
);

-- Public privacy contact requests. No user account is needed; purged after 12 months.
CREATE TABLE privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact text NOT NULL CHECK (char_length(contact) BETWEEN 1 AND 200),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '12 months'),
  CONSTRAINT privacy_requests_expiry_rule CHECK (expires_at = created_at + interval '12 months')
);
CREATE INDEX privacy_requests_expiry ON privacy_requests (expires_at);

CREATE TABLE corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_transaction_id uuid NOT NULL,
  reversal_transaction_id uuid NOT NULL,
  replacement_transaction_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT corrections_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT corrections_original_fk FOREIGN KEY (user_id, original_transaction_id)
    REFERENCES transactions (user_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT corrections_reversal_fk FOREIGN KEY (user_id, reversal_transaction_id)
    REFERENCES transactions (user_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT corrections_replacement_fk FOREIGN KEY (user_id, replacement_transaction_id)
    REFERENCES transactions (user_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT corrections_distinct_txns CHECK (
    original_transaction_id <> reversal_transaction_id
    AND original_transaction_id <> replacement_transaction_id
    AND reversal_transaction_id <> replacement_transaction_id)
);
CREATE UNIQUE INDEX one_correction_per_reversal ON corrections (reversal_transaction_id);
CREATE UNIQUE INDEX one_correction_per_replacement ON corrections (replacement_transaction_id);

ALTER TABLE transactions
  ADD CONSTRAINT transactions_correction_fk FOREIGN KEY (user_id, correction_id)
    REFERENCES corrections (user_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX transactions_correction_role_key ON transactions (user_id, correction_id, correction_role)
  WHERE correction_id IS NOT NULL;
CREATE INDEX transactions_correction ON transactions (user_id, correction_id) WHERE correction_id IS NOT NULL;

-- Durable erasure workflow; no FK to users, so it survives deletion of the profile.
CREATE TABLE erasure_jobs (
  user_id uuid PRIMARY KEY,
  state text NOT NULL DEFAULT 'JOURNAL_PENDING'
    CHECK (state IN ('JOURNAL_PENDING', 'JOURNALED', 'DB_ERASED', 'COMPLETE')),
  requested_at timestamptz NOT NULL,
  journal_written_at timestamptz,
  journal_version text CHECK (journal_version IS NULL OR char_length(journal_version) BETWEEN 1 AND 200),
  erased_at timestamptz,
  journal_acked_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erasure_jobs_journal_state CHECK (
    (state IN ('JOURNALED', 'DB_ERASED', 'COMPLETE')) = (journal_written_at IS NOT NULL AND journal_version IS NOT NULL)),
  CONSTRAINT erasure_jobs_erased_state CHECK (
    (state IN ('DB_ERASED', 'COMPLETE')) = (erased_at IS NOT NULL)),
  CONSTRAINT erasure_jobs_complete_state CHECK (
    (state = 'COMPLETE') = (journal_acked_at IS NOT NULL))
);
CREATE INDEX erasure_jobs_state ON erasure_jobs (state, updated_at);

CREATE TABLE job_runs (
  job_name text NOT NULL,
  run_key text NOT NULL,
  worker_id text NOT NULL,
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  last_error text,
  PRIMARY KEY (job_name, run_key),
  CONSTRAINT job_runs_finish_state CHECK ((status = 'RUNNING') = (finished_at IS NULL))
);
CREATE INDEX job_runs_heartbeat ON job_runs (heartbeat_at);

INSERT INTO audit_metadata_keys (key) VALUES
  ('reason_code'), ('scope'), ('result_code'), ('rate_limit_scope'),
  ('privacy_notice_version'), ('method'), ('count');
-- Seer V0.2 trigger functions

CREATE OR REPLACE FUNCTION guard_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.username <> OLD.username THEN RAISE EXCEPTION 'username is immutable' USING ERRCODE = 'SE001'; END IF;
    IF NEW.adult_attested_at <> OLD.adult_attested_at
       OR NEW.terms_version <> OLD.terms_version
       OR NEW.privacy_notice_version <> OLD.privacy_notice_version THEN
      RAISE EXCEPTION 'attestation and notice versions are immutable' USING ERRCODE = 'SE002';
    END IF;
    IF current_user = 'lifecycle_worker' THEN
      RAISE EXCEPTION 'lifecycle_worker may lock but not modify user rows' USING ERRCODE = 'SE003';
    END IF;
    IF OLD.deletion_effective_at IS NOT NULL AND OLD.deletion_effective_at <= clock_timestamp()
       AND NEW.deletion_effective_at IS NULL THEN
      RAISE EXCEPTION 'deletion grace period has ended' USING ERRCODE = 'SE004';
    END IF;
    IF OLD.deletion_requested_at IS NOT NULL AND NEW.deletion_requested_at IS NOT NULL
       AND (NEW.deletion_requested_at <> OLD.deletion_requested_at
            OR NEW.deletion_effective_at <> OLD.deletion_effective_at) THEN
      RAISE EXCEPTION 'a deletion request is fixed until it is cancelled' USING ERRCODE = 'SE005';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_user BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION guard_user();

CREATE OR REPLACE FUNCTION create_account_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ledger_accounts (user_id, kind, currency, account_id)
  VALUES (NEW.user_id, 'ACCOUNT', NEW.currency, NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER accounts_create_ledger AFTER INSERT ON accounts
  FOR EACH ROW EXECUTE FUNCTION create_account_ledger();

CREATE OR REPLACE FUNCTION guard_ledger_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'eraser' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'ledger accounts are immutable' USING ERRCODE = 'SE006'; END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.kind = 'ACCOUNT' AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'ledger accounts are deleted only with their owner or through erasure' USING ERRCODE = 'SE007';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_ledger_account BEFORE UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION guard_ledger_account();

CREATE OR REPLACE FUNCTION guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dp smallint;
  acct_balance numeric;
BEGIN
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.withdrawal_fee IS NOT NULL AND NEW.withdrawal_fee <> round(NEW.withdrawal_fee, dp) THEN
    RAISE EXCEPTION 'withdrawal fee has too many decimal places for %', NEW.currency USING ERRCODE = 'SE008';
  END IF;
  IF NEW.credit_limit IS NOT NULL AND NEW.credit_limit <> round(NEW.credit_limit, dp) THEN
    RAISE EXCEPTION 'credit limit has too many decimal places for %', NEW.currency USING ERRCODE = 'SE009';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    IF EXISTS (SELECT 1 FROM ledger_accounts l JOIN postings p ON p.ledger_account_id = l.id WHERE l.account_id = OLD.id) THEN
      RAISE EXCEPTION 'account with postings cannot be deleted' USING ERRCODE = 'SE010';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.type <> OLD.type OR NEW.currency <> OLD.currency)
       AND EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.account_id = OLD.id) THEN
      RAISE EXCEPTION 'account type and currency are fixed once a ledger account exists' USING ERRCODE = 'SE011';
    END IF;
    IF OLD.status = 'ACTIVE' AND NEW.status = 'ARCHIVED' THEN
      SELECT COALESCE(SUM(p.amount), 0) INTO acct_balance
      FROM ledger_accounts l
      JOIN postings p ON p.ledger_account_id = l.id
      JOIN transactions t ON t.id = p.transaction_id AND t.status = 'POSTED'
      WHERE l.account_id = OLD.id;
      IF acct_balance <> 0 THEN
        RAISE EXCEPTION 'account can be archived only at a zero balance' USING ERRCODE = 'SE012';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_account BEFORE INSERT OR UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account();

CREATE OR REPLACE FUNCTION guard_category() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    IF OLD.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'built-in categories cannot be deleted' USING ERRCODE = 'SE013';
    END IF;
    IF EXISTS (SELECT 1 FROM ledger_accounts WHERE category_id = OLD.id)
       OR EXISTS (SELECT 1 FROM categories WHERE user_id = OLD.user_id AND parent_id = OLD.id)
       OR EXISTS (SELECT 1 FROM budgets WHERE user_id = OLD.user_id AND category_id = OLD.id) THEN
      RAISE EXCEPTION 'only an unused category can be deleted; archive it instead' USING ERRCODE = 'SE014';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.system_key IS NOT NULL THEN
    IF NEW.user_id <> OLD.user_id OR NEW.name <> OLD.name OR NEW.kind <> OLD.kind
       OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
       OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
       OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
      RAISE EXCEPTION 'built-in categories cannot be renamed, archived, reparented or changed' USING ERRCODE = 'SE015';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.system_key IS NOT NULL AND current_user = 'app_user' THEN
    RAISE EXCEPTION 'built-in categories are created only by signup seeding' USING ERRCODE = 'SE016';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'category system key is immutable' USING ERRCODE = 'SE017';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind THEN
    IF EXISTS (SELECT 1 FROM ledger_accounts WHERE category_id = OLD.id)
       OR EXISTS (SELECT 1 FROM categories WHERE user_id = OLD.user_id AND parent_id = OLD.id)
       OR EXISTS (SELECT 1 FROM budgets WHERE user_id = OLD.user_id AND category_id = OLD.id) THEN
      RAISE EXCEPTION 'category kind is fixed once used, budgeted or with children' USING ERRCODE = 'SE018';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
    SELECT kind, archived_at INTO parent FROM categories
      WHERE user_id = NEW.user_id AND id = NEW.parent_id;
    IF FOUND AND parent.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'cannot unarchive a subcategory under an archived parent' USING ERRCODE = 'SE019';
    END IF;
  END IF;
  IF NEW.archived_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.archived_at IS NULL) THEN
    IF EXISTS (SELECT 1 FROM categories WHERE user_id = NEW.user_id AND parent_id = NEW.id AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'archive subcategories before archiving their parent' USING ERRCODE = 'SE020';
    END IF;
  END IF;
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN RAISE EXCEPTION 'category cannot be its own parent' USING ERRCODE = 'SE021'; END IF;
    SELECT kind, archived_at INTO parent FROM categories WHERE user_id = NEW.user_id AND id = NEW.parent_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'parent category not found for user' USING ERRCODE = 'SE022'; END IF;
    IF parent.kind <> NEW.kind THEN RAISE EXCEPTION 'subcategory must have the same kind as its parent' USING ERRCODE = 'SE023'; END IF;
    IF parent.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
      RAISE EXCEPTION 'cannot place an active category under an archived parent' USING ERRCODE = 'SE024';
    END IF;
    IF EXISTS (
      WITH RECURSIVE ancestors(id) AS (
        SELECT NEW.parent_id
        UNION
        SELECT c.parent_id FROM categories c JOIN ancestors a ON c.id = a.id
        WHERE c.user_id = NEW.user_id AND c.parent_id IS NOT NULL
      )
      SELECT 1 FROM ancestors WHERE id = NEW.id
    ) THEN
      RAISE EXCEPTION 'category cycle detected' USING ERRCODE = 'SE025';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_category BEFORE INSERT OR UPDATE OR DELETE ON categories
  FOR EACH ROW EXECUTE FUNCTION guard_category();

CREATE OR REPLACE FUNCTION guard_tag() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    IF EXISTS (SELECT 1 FROM transaction_tags WHERE tag_id = OLD.id) THEN
      RAISE EXCEPTION 'a used tag can be archived but not deleted' USING ERRCODE = 'SE026';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id <> OLD.user_id THEN RAISE EXCEPTION 'tag owner is immutable' USING ERRCODE = 'SE027'; END IF;
    IF NEW.name <> OLD.name AND EXISTS (SELECT 1 FROM transaction_tags WHERE tag_id = OLD.id) THEN
      RAISE EXCEPTION 'a used tag cannot be renamed' USING ERRCODE = 'SE028';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'a tag starts active' USING ERRCODE = 'SE029';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_tag BEFORE INSERT OR UPDATE OR DELETE ON tags
  FOR EACH ROW EXECUTE FUNCTION guard_tag();

CREATE OR REPLACE FUNCTION guard_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tz text;
  local_today date;
  posting_count integer;
  ccy_count integer;
  orig transactions%ROWTYPE;
  acct_account uuid;
  acct_type text;
  acct_amount numeric;
  src_ccy char(3);
  sys_pos integer;
  sys_neg integer;
  sys_ccy integer;
  orig_ccy char(3);
  new_ccy char(3);
  cat record;
  orig_cat_amount numeric;
  previous_cat_refund numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'posted transactions are immutable' USING ERRCODE = 'SE030';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' THEN
    RAISE EXCEPTION 'posted transactions are immutable' USING ERRCODE = 'SE031';
  END IF;
  SELECT time_zone INTO tz FROM users WHERE id = NEW.user_id;
  local_today := (now() AT TIME ZONE COALESCE(tz, 'UTC'))::date;
  IF NEW.effective_date < DATE '2000-01-01' OR NEW.effective_date > local_today THEN
    RAISE EXCEPTION 'effective date % outside allowed range (2000-01-01 to %)', NEW.effective_date, local_today USING ERRCODE = 'SE032';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.posted_at IS NOT NULL THEN
      RAISE EXCEPTION 'transactions must be inserted as draft without posted_at' USING ERRCODE = 'SE033';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.user_id <> OLD.user_id OR NEW.type <> OLD.type THEN
    RAISE EXCEPTION 'transaction user and type are fixed' USING ERRCODE = 'SE034';
  END IF;
  IF NEW.status = 'DRAFT' THEN RETURN NEW; END IF;
  IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'invalid status transition' USING ERRCODE = 'SE035'; END IF;

  SELECT count(*) INTO posting_count FROM postings WHERE transaction_id = NEW.id;
  IF posting_count < 2 THEN RAISE EXCEPTION 'at least two postings required' USING ERRCODE = 'SE036'; END IF;
  IF EXISTS (SELECT 1 FROM postings WHERE transaction_id = NEW.id GROUP BY currency HAVING sum(amount) <> 0) THEN
    RAISE EXCEPTION 'unbalanced transaction' USING ERRCODE = 'SE037';
  END IF;
  SELECT count(DISTINCT currency) INTO ccy_count FROM postings WHERE transaction_id = NEW.id;

  IF EXISTS (
    SELECT 1 FROM postings p JOIN currencies c ON c.code = p.currency
    WHERE p.transaction_id = NEW.id AND p.amount <> round(p.amount, c.decimal_places)
  ) THEN RAISE EXCEPTION 'amount has too many decimal places for its currency' USING ERRCODE = 'SE038'; END IF;

  -- Serialize posting against concurrent account/category archive or tag archive.
  PERFORM 1 FROM accounts a
    WHERE a.id IN (
      SELECT l.account_id FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.account_id IS NOT NULL)
    ORDER BY a.id FOR SHARE;
  PERFORM 1 FROM categories c
    WHERE c.id IN (
      SELECT l.category_id FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.category_id IS NOT NULL)
    ORDER BY c.id FOR SHARE;
  PERFORM 1 FROM tags tg
    WHERE tg.id IN (SELECT tag_id FROM transaction_tags WHERE transaction_id = NEW.id)
    ORDER BY tg.id FOR SHARE;

  IF EXISTS (
    SELECT 1 FROM postings p
    JOIN ledger_accounts l ON l.id = p.ledger_account_id
    JOIN accounts a ON a.id = l.account_id
    WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND a.status <> 'ACTIVE'
  ) THEN RAISE EXCEPTION 'posting to an archived account' USING ERRCODE = 'SE039'; END IF;

  IF EXISTS (
    SELECT 1 FROM postings p
    JOIN ledger_accounts l ON l.id = p.ledger_account_id
    JOIN categories c ON c.id = l.category_id
    WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.archived_at IS NOT NULL
      AND NEW.type <> 'REVERSAL'
      AND NOT (NEW.type = 'REFUND' AND NEW.original_transaction_id IS NOT NULL)
  ) THEN RAISE EXCEPTION 'posting to an archived category' USING ERRCODE = 'SE040'; END IF;

  IF EXISTS (
    SELECT 1 FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id
    WHERE tt.transaction_id = NEW.id AND tg.archived_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'transaction uses an archived tag' USING ERRCODE = 'SE041'; END IF;

  -- Currency structure and FX-field ownership.
  IF NEW.type = 'TRANSFER' THEN
    IF ccy_count > 2 THEN RAISE EXCEPTION 'a transfer spans at most two currencies' USING ERRCODE = 'SE042'; END IF;
    IF ccy_count = 2 THEN
      IF NEW.fx_rate IS NULL OR NEW.fx_rate_date IS NULL OR NEW.fx_rate_source IS NULL THEN
        RAISE EXCEPTION 'cross-currency transfer requires rate, date and source' USING ERRCODE = 'SE043';
      END IF;
    ELSIF NEW.fx_rate IS NOT NULL OR NEW.fx_rate_date IS NOT NULL OR NEW.fx_rate_source IS NOT NULL THEN
      RAISE EXCEPTION 'a same-currency transfer carries no FX fields' USING ERRCODE = 'SE044';
    END IF;
  ELSIF NEW.type = 'REVERSAL' THEN
    IF ccy_count > 2 THEN RAISE EXCEPTION 'a reversal spans at most two currencies' USING ERRCODE = 'SE045'; END IF;
  ELSE
    IF ccy_count <> 1 THEN RAISE EXCEPTION 'only a cross-currency transfer may span currencies' USING ERRCODE = 'SE046'; END IF;
    IF NEW.fx_rate IS NOT NULL OR NEW.fx_rate_date IS NOT NULL OR NEW.fx_rate_source IS NOT NULL THEN
      RAISE EXCEPTION 'FX fields apply only to a cross-currency transfer and its reversal' USING ERRCODE = 'SE047';
    END IF;
  END IF;

  -- ----- OPENING_BALANCE -----
  IF NEW.type = 'OPENING_BALANCE' THEN
    IF ccy_count <> 1 OR posting_count <> 2
       OR (SELECT count(*) FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
           WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT') <> 1
       OR (SELECT count(*) FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
           WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' AND l.system_code = 'OPENING_EQUITY') <> 1
    THEN RAISE EXCEPTION 'opening balance needs one account posting and one opening-equity posting' USING ERRCODE = 'SE048'; END IF;
    SELECT l.account_id, a.type, p.amount INTO acct_account, acct_type, acct_amount
      FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN accounts a ON a.id = l.account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT';
    PERFORM 1 FROM accounts WHERE id = acct_account FOR UPDATE;
    IF acct_type = 'CARD' AND acct_amount >= 0 THEN
      RAISE EXCEPTION 'a credit-card opening balance is debt stored as a negative balance' USING ERRCODE = 'SE049';
    END IF;
    IF EXISTS (
      SELECT 1 FROM transactions t
      JOIN postings p ON p.transaction_id = t.id
      JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE t.user_id = NEW.user_id AND t.id <> NEW.id AND t.type = 'OPENING_BALANCE' AND t.status = 'POSTED'
        AND l.kind = 'ACCOUNT' AND l.account_id = acct_account
        AND NOT EXISTS (
          SELECT 1 FROM transactions r
          WHERE r.user_id = NEW.user_id AND r.original_transaction_id = t.id
            AND r.type = 'REVERSAL' AND r.status = 'POSTED')
    ) THEN RAISE EXCEPTION 'account already has an opening balance' USING ERRCODE = 'SE050'; END IF;

  -- ----- INCOME -----
  ELSIF NEW.type = 'INCOME' THEN
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
      RAISE EXCEPTION 'income cannot use a system account' USING ERRCODE = 'SE051';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount <= 0) THEN
      RAISE EXCEPTION 'income account postings must be positive' USING ERRCODE = 'SE052';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND (c.id IS NULL OR c.kind <> 'INCOME' OR p.amount >= 0)) THEN
      RAISE EXCEPTION 'income needs a negative income-category posting' USING ERRCODE = 'SE053';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount > 0)
      OR NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'INCOME' AND p.amount < 0)
    THEN RAISE EXCEPTION 'income needs a receiving account and an income category' USING ERRCODE = 'SE054'; END IF;

  -- ----- EXPENSE -----
  ELSIF NEW.type = 'EXPENSE' THEN
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
      RAISE EXCEPTION 'expense cannot use a system account' USING ERRCODE = 'SE055';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount >= 0) THEN
      RAISE EXCEPTION 'expense account postings must be negative' USING ERRCODE = 'SE056';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount <= 0)) THEN
      RAISE EXCEPTION 'expense needs a positive expense-category posting' USING ERRCODE = 'SE057';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount < 0)
      OR NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'EXPENSE' AND p.amount > 0)
    THEN RAISE EXCEPTION 'expense needs a paying account and an expense category' USING ERRCODE = 'SE058'; END IF;

  -- ----- TRANSFER -----
  ELSIF NEW.type = 'TRANSFER' THEN
    IF ccy_count = 1 THEN
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
        RAISE EXCEPTION 'a same-currency transfer cannot use a clearing account' USING ERRCODE = 'SE059';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        LEFT JOIN categories c ON c.id = l.category_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
          AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount <= 0)) THEN
        RAISE EXCEPTION 'a transfer fee must be a positive expense-category posting' USING ERRCODE = 'SE060';
      END IF;
      SELECT count(*) FILTER (WHERE total < 0), count(*) FILTER (WHERE total > 0)
        INTO sys_neg, sys_pos
      FROM (
        SELECT sum(p.amount) AS total
        FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT'
        GROUP BY p.ledger_account_id
      ) balances;
      IF sys_neg <> 1 OR sys_pos <> 1 THEN
        RAISE EXCEPTION 'transfer needs exactly one source and one destination account' USING ERRCODE = 'SE061';
      END IF;
    ELSE
      -- Cross-currency: one source currency (clearing positive) and one destination currency (clearing negative).
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' AND l.system_code <> 'FX_CLEARING') THEN
        RAISE EXCEPTION 'a cross-currency transfer uses only FX clearing accounts' USING ERRCODE = 'SE062';
      END IF;
      IF (SELECT count(DISTINCT p.currency) FROM postings p
          JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') <> 2 THEN
        RAISE EXCEPTION 'a cross-currency transfer needs clearing postings in both currencies' USING ERRCODE = 'SE063';
      END IF;
      SELECT count(*) INTO sys_pos FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
        GROUP BY p.currency HAVING sum(p.amount) > 0) s;
      SELECT count(*) INTO sys_neg FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
        GROUP BY p.currency HAVING sum(p.amount) < 0) s;
      SELECT count(*) INTO sys_ccy FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' GROUP BY p.currency) s;
      IF sys_pos <> 1 OR sys_neg <> 1 OR sys_ccy <> 2 THEN
        RAISE EXCEPTION 'cross-currency clearing must be positive in the source currency and negative in the destination currency' USING ERRCODE = 'SE064';
      END IF;
      SELECT min(p.currency::text)::char(3) INTO src_ccy FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
        GROUP BY p.currency HAVING sum(p.amount) > 0) s
        JOIN postings p ON p.currency = s.currency;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'ACCOUNT' AND p.amount >= 0) THEN
        RAISE EXCEPTION 'source-currency account postings must be negative' USING ERRCODE = 'SE065';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        LEFT JOIN categories c ON c.id = l.category_id
        WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'CATEGORY'
          AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount <= 0)) THEN
        RAISE EXCEPTION 'a cross-currency transfer fee must be a positive expense in the source currency' USING ERRCODE = 'SE066';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'SYSTEM' AND p.amount <= 0) THEN
        RAISE EXCEPTION 'source-currency clearing postings must be positive' USING ERRCODE = 'SE067';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'CATEGORY') THEN
        RAISE EXCEPTION 'a cross-currency fee is charged only in the source currency' USING ERRCODE = 'SE068';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'ACCOUNT' AND p.amount <= 0) THEN
        RAISE EXCEPTION 'destination-currency account postings must be positive' USING ERRCODE = 'SE069';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'SYSTEM' AND p.amount >= 0) THEN
        RAISE EXCEPTION 'destination-currency clearing postings must be negative' USING ERRCODE = 'SE070';
      END IF;
      IF (SELECT count(DISTINCT p.ledger_account_id) FROM postings p
          JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'ACCOUNT') <> 1
        OR (SELECT count(DISTINCT p.ledger_account_id) FROM postings p
          JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'ACCOUNT') <> 1
      THEN RAISE EXCEPTION 'cross-currency transfer needs one source and one destination account' USING ERRCODE = 'SE071'; END IF;
    END IF;

  -- ----- REFUND -----
  ELSIF NEW.type = 'REFUND' THEN
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
      RAISE EXCEPTION 'refund cannot use a system account' USING ERRCODE = 'SE072';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount <= 0) THEN
      RAISE EXCEPTION 'refund account postings must be positive' USING ERRCODE = 'SE073';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount >= 0)) THEN
      RAISE EXCEPTION 'refund needs a negative expense-category posting' USING ERRCODE = 'SE074';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount > 0)
      OR NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'EXPENSE' AND p.amount < 0)
    THEN RAISE EXCEPTION 'refund needs a receiving account and an expense category' USING ERRCODE = 'SE075'; END IF;

    IF NEW.original_transaction_id IS NOT NULL THEN
      SELECT * INTO orig FROM transactions
        WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id FOR UPDATE;
      IF NOT FOUND OR orig.status <> 'POSTED' OR orig.type <> 'EXPENSE' THEN
        RAISE EXCEPTION 'linked refund needs a posted expense original' USING ERRCODE = 'SE076';
      END IF;
      IF NEW.effective_date < orig.effective_date THEN
        RAISE EXCEPTION 'linked refund cannot be dated before the purchase' USING ERRCODE = 'SE077';
      END IF;
      IF EXISTS (
        SELECT 1 FROM transactions rv
        WHERE rv.user_id = NEW.user_id AND rv.original_transaction_id = NEW.original_transaction_id
          AND rv.type = 'REVERSAL' AND rv.status = 'POSTED'
      ) THEN RAISE EXCEPTION 'cannot refund a reversed purchase' USING ERRCODE = 'SE078'; END IF;
      SELECT min(p.currency::text)::char(3) INTO orig_ccy FROM postings p WHERE p.transaction_id = NEW.original_transaction_id;
      SELECT min(p.currency::text)::char(3) INTO new_ccy FROM postings p WHERE p.transaction_id = NEW.id;
      IF new_ccy IS DISTINCT FROM orig_ccy THEN
        RAISE EXCEPTION 'linked refund must use the purchase currency' USING ERRCODE = 'SE079';
      END IF;
      SELECT min(p.currency::text)::char(3) INTO orig_ccy FROM postings p WHERE p.transaction_id = NEW.original_transaction_id;
      -- Per-category remaining value.
      FOR cat IN
        SELECT l.category_id, -SUM(p.amount) AS refund_amount
        FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        GROUP BY l.category_id
      LOOP
        SELECT COALESCE(SUM(p.amount), 0) INTO orig_cat_amount
        FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.original_transaction_id AND l.kind = 'CATEGORY' AND l.category_id = cat.category_id;
        SELECT COALESCE(SUM(-p.amount), 0) INTO previous_cat_refund
        FROM transactions rt
        JOIN postings p ON p.transaction_id = rt.id
        JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE rt.user_id = NEW.user_id AND rt.original_transaction_id = NEW.original_transaction_id
          AND rt.type = 'REFUND' AND rt.status = 'POSTED'
          AND l.kind = 'CATEGORY' AND l.category_id = cat.category_id
          AND NOT EXISTS (
            SELECT 1 FROM transactions rr
            WHERE rr.user_id = rt.user_id AND rr.original_transaction_id = rt.id
              AND rr.type = 'REVERSAL' AND rr.status = 'POSTED');
        IF cat.refund_amount <= 0 OR orig_cat_amount <= 0
           OR previous_cat_refund + cat.refund_amount > orig_cat_amount THEN
          RAISE EXCEPTION 'linked refund exceeds the remaining amount for that purchase category' USING ERRCODE = 'SE080';
        END IF;
      END LOOP;
    END IF;

  -- ----- REVERSAL -----
  ELSIF NEW.type = 'REVERSAL' THEN
    SELECT * INTO orig FROM transactions
      WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id FOR UPDATE;
    IF NOT FOUND OR orig.status <> 'POSTED' OR orig.type = 'REVERSAL' THEN
      RAISE EXCEPTION 'reversal needs a posted non-reversal original' USING ERRCODE = 'SE081';
    END IF;
    IF NEW.effective_date <> orig.effective_date THEN
      RAISE EXCEPTION 'reversal must keep the original effective date' USING ERRCODE = 'SE082';
    END IF;
    IF NEW.fx_rate IS DISTINCT FROM orig.fx_rate
       OR NEW.fx_rate_date IS DISTINCT FROM orig.fx_rate_date
       OR NEW.fx_rate_source IS DISTINCT FROM orig.fx_rate_source THEN
      RAISE EXCEPTION 'reversal must copy the original FX details' USING ERRCODE = 'SE083';
    END IF;
    IF EXISTS (
      SELECT 1 FROM transactions r
      WHERE r.user_id = NEW.user_id AND r.original_transaction_id = NEW.original_transaction_id
        AND r.type = 'REVERSAL' AND r.status = 'POSTED' AND r.id <> NEW.id
    ) THEN RAISE EXCEPTION 'transaction has already been reversed' USING ERRCODE = 'SE084'; END IF;
    IF EXISTS (
      WITH orig_postings AS (
        SELECT ledger_account_id, currency, sum(amount) AS total
        FROM postings WHERE transaction_id = NEW.original_transaction_id
        GROUP BY ledger_account_id, currency
      ), reversal_postings AS (
        SELECT ledger_account_id, currency, sum(amount) AS total
        FROM postings WHERE transaction_id = NEW.id
        GROUP BY ledger_account_id, currency
      )
      SELECT 1 FROM orig_postings o FULL OUTER JOIN reversal_postings r
        USING (ledger_account_id, currency)
      WHERE o.total IS DISTINCT FROM (-r.total)
    ) THEN RAISE EXCEPTION 'reversal must mirror original postings exactly' USING ERRCODE = 'SE085'; END IF;
    IF EXISTS (
      SELECT 1 FROM transactions r
      WHERE r.user_id = NEW.user_id AND r.original_transaction_id = NEW.original_transaction_id
        AND r.type = 'REFUND' AND r.status = 'POSTED'
        AND NOT EXISTS (
          SELECT 1 FROM transactions rr
          WHERE rr.user_id = NEW.user_id AND rr.original_transaction_id = r.id
            AND rr.type = 'REVERSAL' AND rr.status = 'POSTED')
    ) THEN RAISE EXCEPTION 'reverse linked refunds first' USING ERRCODE = 'SE086'; END IF;
  END IF;

  NEW.posted_at := COALESCE(NEW.posted_at, now());
  RETURN NEW;
END $$;
CREATE TRIGGER guard_transaction BEFORE INSERT OR UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION guard_transaction();

CREATE OR REPLACE FUNCTION guard_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx_status text;
  tx_type text;
  tx_orig uuid;
  dp smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'posted postings are immutable' USING ERRCODE = 'SE087';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'posted postings are immutable' USING ERRCODE = 'SE088'; END IF;
    IF NEW.transaction_id <> OLD.transaction_id OR NEW.user_id <> OLD.user_id THEN
      RAISE EXCEPTION 'posting ownership is fixed' USING ERRCODE = 'SE089';
    END IF;
  END IF;
  SELECT status, type, original_transaction_id INTO tx_status, tx_type, tx_orig
    FROM transactions WHERE id = NEW.transaction_id FOR SHARE;
  IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'posted postings are immutable' USING ERRCODE = 'SE090'; END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_accounts l JOIN accounts a ON a.id = l.account_id
    WHERE l.id = NEW.ledger_account_id AND l.kind = 'ACCOUNT' AND a.status <> 'ACTIVE'
  ) THEN RAISE EXCEPTION 'posting to an archived account' USING ERRCODE = 'SE091'; END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_accounts l JOIN categories c ON c.id = l.category_id
    WHERE l.id = NEW.ledger_account_id AND l.kind = 'CATEGORY' AND c.archived_at IS NOT NULL
      AND tx_type <> 'REVERSAL'
      AND NOT (tx_type = 'REFUND' AND tx_orig IS NOT NULL)
  ) THEN RAISE EXCEPTION 'posting to an archived category' USING ERRCODE = 'SE092'; END IF;
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.amount <> round(NEW.amount, dp) THEN
    RAISE EXCEPTION 'amount has too many decimal places for %', NEW.currency USING ERRCODE = 'SE093';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_posting BEFORE INSERT OR UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION guard_posting();

CREATE OR REPLACE FUNCTION guard_transaction_tag() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx_status text;
  tag_archived timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'tags on a posted transaction are immutable' USING ERRCODE = 'SE094';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'tags on a posted transaction are immutable' USING ERRCODE = 'SE095'; END IF;
  END IF;
  SELECT status INTO tx_status FROM transactions WHERE id = NEW.transaction_id FOR SHARE;
  IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'tags on a posted transaction are immutable' USING ERRCODE = 'SE096'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT archived_at INTO tag_archived FROM tags WHERE id = NEW.tag_id AND user_id = NEW.user_id;
    IF tag_archived IS NOT NULL THEN RAISE EXCEPTION 'cannot attach an archived tag' USING ERRCODE = 'SE097'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_transaction_tag BEFORE INSERT OR UPDATE OR DELETE ON transaction_tags
  FOR EACH ROW EXECUTE FUNCTION guard_transaction_tag();

CREATE OR REPLACE FUNCTION guard_budget() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dp smallint;
  cat record;
BEGIN
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.limit_amount <> round(NEW.limit_amount, dp) THEN
    RAISE EXCEPTION 'budget limit has too many decimal places for %', NEW.currency USING ERRCODE = 'SE098';
  END IF;
  IF NEW.category_id IS NOT NULL THEN
    SELECT kind, archived_at INTO cat FROM categories WHERE user_id = NEW.user_id AND id = NEW.category_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'budget category not found for user' USING ERRCODE = 'SE099'; END IF;
    IF cat.kind <> 'EXPENSE' THEN RAISE EXCEPTION 'budgets apply to expense categories' USING ERRCODE = 'SE100'; END IF;
    IF cat.archived_at IS NOT NULL AND (
         TG_OP = 'INSERT'
         OR NEW.limit_amount IS DISTINCT FROM OLD.limit_amount
         OR NEW.currency IS DISTINCT FROM OLD.currency
         OR NEW.category_id IS DISTINCT FROM OLD.category_id
         OR NEW.month IS DISTINCT FROM OLD.month) THEN
      RAISE EXCEPTION 'a budget for an archived category is read-only' USING ERRCODE = 'SE101';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.category_id IS DISTINCT FROM OLD.category_id THEN
      IF EXISTS (SELECT 1 FROM budgets WHERE user_id = NEW.user_id AND month = NEW.month AND category_id = NEW.category_id AND id <> NEW.id) THEN
        RAISE EXCEPTION 'budget already exists for that category and month' USING ERRCODE = 'SE102';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_budget BEFORE INSERT OR UPDATE ON budgets
  FOR EACH ROW EXECUTE FUNCTION guard_budget();

CREATE OR REPLACE FUNCTION guard_device_reset() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN RAISE EXCEPTION 'request must start pending' USING ERRCODE = 'SE103'; END IF;
    IF NEW.effective_at <> NEW.created_at + interval '48 hours' THEN RAISE EXCEPTION 'device reset wait is 48 hours' USING ERRCODE = 'SE104'; END IF;
    IF NEW.expires_at <> NEW.effective_at + interval '7 days' THEN RAISE EXCEPTION 'device reset expires 7 days after the effective time' USING ERRCODE = 'SE105'; END IF;
    IF NOT EXISTS (SELECT 1 FROM trusted_devices WHERE id = NEW.device_id AND user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'trusted device does not belong to user' USING ERRCODE = 'SE106';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'closed device reset cannot change' USING ERRCODE = 'SE107'; END IF;
    IF NEW.status = 'COMPLETED' THEN
      IF now() < OLD.effective_at THEN RAISE EXCEPTION 'device reset cannot complete before 48 hours' USING ERRCODE = 'SE108'; END IF;
      IF now() > OLD.expires_at THEN RAISE EXCEPTION 'device reset has expired' USING ERRCODE = 'SE109'; END IF;
      IF NEW.completed_at IS NULL THEN RAISE EXCEPTION 'completed_at required' USING ERRCODE = 'SE110'; END IF;
    ELSIF NEW.status = 'CANCELLED' THEN
      IF NEW.cancel_reason = 'REAUTH_SESSION' THEN
        SELECT created_at, reauthenticated_at, revoked_at INTO s
          FROM sessions WHERE id = NEW.cancelled_by_session_id AND user_id = NEW.user_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'cancelling session not found' USING ERRCODE = 'SE111'; END IF;
        IF s.created_at >= OLD.created_at THEN RAISE EXCEPTION 'only a session created before the request may cancel' USING ERRCODE = 'SE112'; END IF;
        IF s.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'session is revoked' USING ERRCODE = 'SE113'; END IF;
        IF s.reauthenticated_at IS NULL OR s.reauthenticated_at < now() - interval '15 minutes' THEN
          RAISE EXCEPTION 'recent reauthentication required' USING ERRCODE = 'SE114';
        END IF;
      ELSIF NEW.cancel_reason IN ('PASSWORD_SIGNIN', 'RECOVERY_CODE') THEN
        IF NEW.cancelled_by_session_id IS NOT NULL THEN RAISE EXCEPTION 'no session reference for this cancellation reason' USING ERRCODE = 'SE115'; END IF;
      ELSE
        RAISE EXCEPTION 'invalid cancel reason' USING ERRCODE = 'SE116';
      END IF;
    ELSIF NEW.status = 'EXPIRED' THEN
      IF now() <= OLD.expires_at THEN RAISE EXCEPTION 'device reset not yet expired' USING ERRCODE = 'SE117'; END IF;
    ELSE
      RAISE EXCEPTION 'invalid device reset transition' USING ERRCODE = 'SE118';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_device_reset BEFORE INSERT OR UPDATE ON device_reset_requests
  FOR EACH ROW EXECUTE FUNCTION guard_device_reset();

CREATE OR REPLACE FUNCTION guard_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF jsonb_typeof(NEW.metadata) <> 'object' THEN
      RAISE EXCEPTION 'audit metadata must be an object' USING ERRCODE = 'SE119';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_each(NEW.metadata) e
      LEFT JOIN audit_metadata_keys k ON k.key = e.key
      WHERE k.key IS NULL
        OR jsonb_typeof(e.value) NOT IN ('string', 'number', 'boolean', 'null')
        OR (jsonb_typeof(e.value) = 'string' AND char_length(e.value #>> '{}') > 100)
    ) THEN RAISE EXCEPTION 'audit metadata key or value is not allowed' USING ERRCODE = 'SE120'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF current_user = 'eraser'
       AND NEW.action = OLD.action
       AND NEW.target_type = OLD.target_type
       AND NEW.outcome = OLD.outcome
       AND NEW.request_id IS NOT DISTINCT FROM OLD.request_id
       AND NEW.address_hash IS NOT DISTINCT FROM OLD.address_hash
       AND NEW.metadata = OLD.metadata
       AND NEW.occurred_at = OLD.occurred_at
       AND (NEW.actor_id IS NOT DISTINCT FROM OLD.actor_id OR NEW.actor_id IS NULL)
       AND (NEW.target_id IS NOT DISTINCT FROM OLD.target_id OR NEW.target_id IS NULL)
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = 'SE121';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'audit_maintenance' AND OLD.occurred_at < now() - interval '12 months' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = 'SE122';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_audit BEFORE INSERT OR UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guard_audit();

CREATE OR REPLACE FUNCTION guard_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'corrections are immutable' USING ERRCODE = 'SE123';
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'corrections are immutable' USING ERRCODE = 'SE124'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_correction BEFORE UPDATE OR DELETE ON corrections
  FOR EACH ROW EXECUTE FUNCTION guard_correction();

CREATE OR REPLACE FUNCTION check_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orig transactions%ROWTYPE;
  rev transactions%ROWTYPE;
  repl transactions%ROWTYPE;
BEGIN
  SELECT * INTO orig FROM transactions WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id;
  IF NOT FOUND OR orig.status <> 'POSTED' OR orig.type = 'REVERSAL' THEN
    RAISE EXCEPTION 'correction original must be a posted non-reversal transaction' USING ERRCODE = 'SE125';
  END IF;
  SELECT * INTO rev FROM transactions WHERE user_id = NEW.user_id AND id = NEW.reversal_transaction_id;
  IF NOT FOUND OR rev.status <> 'POSTED' OR rev.type <> 'REVERSAL'
     OR rev.original_transaction_id IS DISTINCT FROM NEW.original_transaction_id
     OR rev.correction_id IS DISTINCT FROM NEW.id
     OR rev.correction_role IS DISTINCT FROM 'REVERSAL' THEN
    RAISE EXCEPTION 'correction reversal is missing or inconsistent' USING ERRCODE = 'SE126';
  END IF;
  SELECT * INTO repl FROM transactions WHERE user_id = NEW.user_id AND id = NEW.replacement_transaction_id;
  IF NOT FOUND OR repl.status <> 'POSTED' OR repl.type = 'REVERSAL'
     OR repl.correction_id IS DISTINCT FROM NEW.id
     OR repl.correction_role IS DISTINCT FROM 'REPLACEMENT' THEN
    RAISE EXCEPTION 'correction replacement is missing or inconsistent' USING ERRCODE = 'SE127';
  END IF;
  IF repl.type <> orig.type THEN
    RAISE EXCEPTION 'correction replacement must keep the original transaction type' USING ERRCODE = 'SE128';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER corrections_validate AFTER INSERT OR UPDATE ON corrections
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_correction();

CREATE OR REPLACE FUNCTION guard_erasure_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'JOURNAL_PENDING' OR NEW.journal_written_at IS NOT NULL
       OR NEW.erased_at IS NOT NULL OR NEW.journal_acked_at IS NOT NULL THEN
      RAISE EXCEPTION 'an erasure job starts pending' USING ERRCODE = 'SE129';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state <> OLD.state THEN
    IF NOT ((OLD.state = 'JOURNAL_PENDING' AND NEW.state = 'JOURNALED')
         OR (OLD.state = 'JOURNALED' AND NEW.state = 'DB_ERASED')
         OR (OLD.state = 'DB_ERASED' AND NEW.state = 'COMPLETE')) THEN
      RAISE EXCEPTION 'invalid erasure job transition' USING ERRCODE = 'SE130';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_erasure_job BEFORE INSERT OR UPDATE ON erasure_jobs
  FOR EACH ROW EXECUTE FUNCTION guard_erasure_job();

CREATE OR REPLACE FUNCTION guard_erasure_job_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'lifecycle_worker' AND OLD.state = 'COMPLETE'
     AND OLD.journal_acked_at < now() - interval '35 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'only lifecycle_worker may purge a completed erasure job older than 35 days' USING ERRCODE = 'SE131';
  RETURN OLD;
END $$;
CREATE TRIGGER guard_erasure_job_delete BEFORE DELETE ON erasure_jobs
  FOR EACH ROW EXECUTE FUNCTION guard_erasure_job_delete();

CREATE OR REPLACE FUNCTION guard_privacy_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'privacy requests are immutable' USING ERRCODE = 'SE132';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'lifecycle_worker' AND OLD.expires_at <= clock_timestamp() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'only lifecycle_worker may purge an expired privacy request' USING ERRCODE = 'SE133';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_privacy_request BEFORE UPDATE OR DELETE ON privacy_requests
  FOR EACH ROW EXECUTE FUNCTION guard_privacy_request();
-- Seer V0.2 roles, row-level security and erasure function

CREATE ROLE app_user NOLOGIN;
CREATE ROLE app_auth NOLOGIN BYPASSRLS;
CREATE ROLE lifecycle_worker NOLOGIN BYPASSRLS;
CREATE ROLE eraser NOLOGIN BYPASSRLS;
CREATE ROLE audit_maintenance NOLOGIN BYPASSRLS;

CREATE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

GRANT USAGE ON SCHEMA public TO app_user, app_auth, lifecycle_worker, eraser, audit_maintenance;

-- app_user: authenticated financial, reporting, settings and export traffic. RLS applies to every tenant table.
GRANT SELECT ON currencies, audit_event_types, audit_metadata_keys TO app_user;
-- Column-level users grant hides password_hash from the financial/request role.
GRANT SELECT (id, username, reporting_currency, time_zone, preferences, adult_attested_at,
  terms_version, privacy_notice_version, created_at, deletion_requested_at, deletion_effective_at)
  ON users TO app_user;
GRANT UPDATE (reporting_currency, time_zone, preferences) ON users TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON accounts, categories, tags, budgets, transaction_drafts TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON transactions, postings, transaction_tags TO app_user;
GRANT SELECT, INSERT ON ledger_accounts TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON exchange_rates TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys TO app_user;
GRANT INSERT ON audit_events TO app_user;
-- Session rows are read and row-locked for revalidation; identity routes run under app_auth.
GRANT SELECT ON sessions TO app_user;
GRANT SELECT, INSERT ON corrections TO app_user;

-- app_auth: public credential endpoints, session/security operations and rate-limit counters.
-- It has no ledger, budget, rate, draft, idempotency or correction grants.
GRANT SELECT, INSERT, UPDATE ON users TO app_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON sign_in_attempt_buckets TO app_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_code_attempts, auth_rate_limits TO app_auth;
GRANT SELECT, INSERT, UPDATE ON sessions, trusted_devices, recovery_codes, device_reset_requests TO app_auth;
GRANT INSERT ON privacy_requests TO app_auth;
GRANT SELECT ON currencies, audit_event_types, audit_metadata_keys TO app_auth;
GRANT INSERT ON audit_events TO app_auth;

-- Background workers use their own connection roles; none is granted to app_user or app_auth.
GRANT SELECT (id, deletion_requested_at, deletion_effective_at) ON users TO lifecycle_worker;
GRANT SELECT ON currencies, audit_event_types, audit_metadata_keys TO lifecycle_worker;
GRANT UPDATE (deletion_requested_at, deletion_effective_at) ON users TO lifecycle_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON erasure_jobs TO lifecycle_worker;
GRANT SELECT, INSERT, UPDATE ON job_runs TO lifecycle_worker;
GRANT SELECT, UPDATE, DELETE ON sessions, trusted_devices, device_reset_requests,
  recovery_code_attempts, auth_rate_limits, sign_in_attempt_buckets, idempotency_keys,
  transaction_drafts TO lifecycle_worker;
GRANT SELECT, DELETE ON privacy_requests TO lifecycle_worker;
GRANT SELECT, INSERT, DELETE ON exchange_rates TO lifecycle_worker;
GRANT INSERT ON audit_events TO lifecycle_worker;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO eraser;
REVOKE SELECT ON privacy_requests FROM eraser;
GRANT SELECT, UPDATE (state, erased_at, updated_at) ON erasure_jobs TO eraser;
GRANT DELETE ON users, accounts, categories, tags, ledger_accounts, transactions,
  transaction_drafts, postings, transaction_tags, budgets, exchange_rates, idempotency_keys,
  recovery_codes, trusted_devices, sessions, device_reset_requests, corrections TO eraser;
GRANT UPDATE (actor_id, target_id) ON audit_events TO eraser;

GRANT SELECT, DELETE ON audit_events TO audit_maintenance;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user, app_auth, lifecycle_worker;

-- Narrow SECURITY DEFINER seeding for signup: creates only the built-in categories for one new user.
CREATE FUNCTION seed_builtin_categories(target_user uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  previous_user text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = target_user) THEN
    RAISE EXCEPTION 'user not found for built-in category seeding' USING ERRCODE = 'SE134';
  END IF;
  previous_user := current_setting('app.user_id', true);
  PERFORM set_config('app.user_id', target_user::text, true);
  INSERT INTO categories (user_id, name, kind, system_key) VALUES
    (target_user, 'Salary', 'INCOME', 'income_salary'),
    (target_user, 'Business', 'INCOME', 'income_business'),
    (target_user, 'Interest', 'INCOME', 'income_interest'),
    (target_user, 'Other income', 'INCOME', 'income_other'),
    (target_user, 'Food', 'EXPENSE', 'expense_food'),
    (target_user, 'Transport', 'EXPENSE', 'expense_transport'),
    (target_user, 'Housing', 'EXPENSE', 'expense_housing'),
    (target_user, 'Utilities', 'EXPENSE', 'expense_utilities'),
    (target_user, 'Health', 'EXPENSE', 'expense_health'),
    (target_user, 'Education', 'EXPENSE', 'expense_education'),
    (target_user, 'Entertainment', 'EXPENSE', 'expense_entertainment'),
    (target_user, 'Shopping', 'EXPENSE', 'expense_shopping'),
    (target_user, 'Personal care', 'EXPENSE', 'expense_personal_care'),
    (target_user, 'Bank charges', 'EXPENSE', 'expense_bank_charges'),
    (target_user, 'Other expense', 'EXPENSE', 'expense_other')
  ON CONFLICT DO NOTHING;
  PERFORM set_config('app.user_id', COALESCE(previous_user, ''), true);
END $$;
REVOKE ALL ON FUNCTION seed_builtin_categories(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION seed_builtin_categories(uuid) TO app_auth;

-- Erasure function runs as the calling eraser role, so the guards can distinguish it from app traffic.
CREATE FUNCTION erase_user_data(target_user uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  removed boolean;
  job text;
BEGIN
  SELECT state INTO job FROM erasure_jobs WHERE user_id = target_user FOR UPDATE;
  IF job IS DISTINCT FROM 'JOURNALED' THEN
    RAISE EXCEPTION 'erasure requires a JOURNALED erasure job' USING ERRCODE = 'SE135';
  END IF;

  UPDATE audit_events
     SET actor_id = CASE WHEN actor_id = target_user THEN NULL ELSE actor_id END,
         target_id = CASE WHEN target_id = target_user THEN NULL ELSE target_id END
   WHERE actor_id = target_user OR target_id = target_user;

  -- Delete every guarded child directly as eraser; do not rely on cascades whose
  -- RI triggers would run outside the eraser role. Order respects all foreign keys.
  DELETE FROM postings WHERE user_id = target_user;
  DELETE FROM transaction_tags WHERE user_id = target_user;
  DELETE FROM transaction_drafts WHERE user_id = target_user;
  DELETE FROM budgets WHERE user_id = target_user;
  DELETE FROM exchange_rates WHERE user_id = target_user;
  DELETE FROM idempotency_keys WHERE user_id = target_user;
  DELETE FROM recovery_codes WHERE user_id = target_user;
  DELETE FROM device_reset_requests WHERE user_id = target_user;
  DELETE FROM sessions WHERE user_id = target_user;
  DELETE FROM trusted_devices WHERE user_id = target_user;
  DELETE FROM corrections WHERE user_id = target_user;
  DELETE FROM transactions WHERE user_id = target_user;
  DELETE FROM ledger_accounts WHERE user_id = target_user;
  DELETE FROM accounts WHERE user_id = target_user;
  DELETE FROM tags WHERE user_id = target_user;
  DELETE FROM categories WHERE user_id = target_user;
  DELETE FROM users WHERE id = target_user;
  removed := FOUND;

  UPDATE erasure_jobs
     SET state = 'DB_ERASED', erased_at = now(), updated_at = now()
   WHERE user_id = target_user AND state = 'JOURNALED';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'erasure job could not be marked DB_ERASED' USING ERRCODE = 'SE136';
  END IF;
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION erase_user_data(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_user_data(uuid) TO eraser;

-- RLS: every table holding a user's data is filtered by the transaction-local app.user_id.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_self ON users FOR ALL
  USING (id = app_user_id()) WITH CHECK (id = app_user_id());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'accounts', 'categories', 'tags', 'ledger_accounts', 'transactions',
    'transaction_drafts', 'postings', 'transaction_tags', 'budgets', 'idempotency_keys',
    'recovery_codes', 'trusted_devices', 'sessions', 'device_reset_requests', 'corrections'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END $$;

-- Global fetched rates are readable but only manual rates owned by the user are writable.
ALTER TABLE exchange_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE exchange_rates FORCE ROW LEVEL SECURITY;
CREATE POLICY rate_read ON exchange_rates FOR SELECT
  USING (user_id IS NULL OR user_id = app_user_id());
CREATE POLICY rate_insert_manual ON exchange_rates FOR INSERT
  WITH CHECK (user_id = app_user_id() AND source = 'MANUAL');
CREATE POLICY rate_change_manual ON exchange_rates FOR UPDATE
  USING (user_id = app_user_id() AND source = 'MANUAL')
  WITH CHECK (user_id = app_user_id() AND source = 'MANUAL');
CREATE POLICY rate_delete_manual ON exchange_rates FOR DELETE
  USING (user_id = app_user_id() AND source = 'MANUAL');

-- Audit history is write-only for request roles. Only eraser/maintenance (BYPASSRLS) can change it.
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_insert_only ON audit_events FOR INSERT
  WITH CHECK (actor_id IS NULL OR actor_id = app_user_id());

-- Service-only tables: no policies, so non-bypass request roles cannot read them even if granted later.
ALTER TABLE erasure_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE erasure_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE recovery_code_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_code_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_rate_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE sign_in_attempt_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE sign_in_attempt_buckets FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_requests FORCE ROW LEVEL SECURITY;
```
