# IRONVEIL — Database Design

Hirushikanth Vidyanandan · V0.1 · 26 December 2026

## 1. Conventions

PostgreSQL 16. IDs are UUIDs, money is `NUMERIC(19,4)`, rates are `NUMERIC(20,10)`, timestamps are `timestamptz` and the effective date is a `DATE`. Currency codes are ISO 4217 and `currencies.decimal_places` limits how many decimals each currency may use. Balances are never stored.

Roles: the application runs as `app_user`, which owns no tables and has no TRUNCATE and no UPDATE or DELETE on `audit_events`. `eraser` may delete user data and scrub audit identity. `audit_maintenance` may delete audit rows older than 12 months. The erasure journal lives outside the primary database backups.

The full tested DDL is in Appendix A. Section 5 has the queries and indexes; section 6 covers deletion, retention and migrations; section 7 lists the tests that must run in CI against PostgreSQL 16.

## 2. Core relationships

```mermaid
erDiagram
    users ||--o{ accounts : ""
    users ||--o{ categories : ""
    users ||--o{ tags : ""
    users ||--o{ ledger_accounts : ""
    users ||--o{ transactions : ""
    users ||--o{ transaction_drafts : ""
    users ||--o{ budgets : ""
    accounts ||--o| ledger_accounts : ""
    categories ||--o{ ledger_accounts : ""
    categories ||--o{ budgets : ""
    transactions ||--o{ postings : ""
    transactions ||--o{ transaction_tags : ""
    tags ||--o{ transaction_tags : ""
    transactions ||--o{ transactions : "original"
    ledger_accounts ||--o{ postings : ""
    users ||--o{ recovery_codes : ""
    users ||--o{ trusted_devices : ""
    users ||--o{ sessions : ""
    users ||--o{ device_reset_requests : ""
    trusted_devices ||--o{ device_reset_requests : ""
```

## 3. Tables

| Group | Table | Columns and key rules |
|---|---|---|
| Reference | currencies | code, decimal_places. ISO 4217 uppercase; 0–4 decimals |
| Identity | users | id, username, password_hash, reporting_currency, time_zone, preferences, failed_logins, last_failed_login_at, login_next_allowed_at, created_at, deletion_requested_at, deletion_effective_at. Unique username ignoring case; failures >= 0; deletion fields set together with a 30-day effective date; no role, email or TOTP columns |
| Identity | sessions | id, user_id, device_id, token_hash, created_at, expires_at, absolute_expires_at, reauthenticated_at, last_seen_at, revoked_at. Token hash only; `expires_at <= absolute_expires_at`; absolute expiry after creation |
| Identity | trusted_devices | id, user_id, token_hash, created_at, last_used_at, expires_at, revoked_at. Token hash only; 90 days unused |
| Identity | recovery_codes | id, user_id, code_hash, created_at, used_at, revoked_at. Peppered HMAC hash only; cannot be both used and revoked; active rows indexed per user |
| Identity | device_reset_requests | id, user_id, device_id, status, created_at, effective_at, expires_at, completed_at, cancelled_at, cancel_reason, cancelled_by_session_id. One PENDING per user; 48-hour wait; expiry 7 days after effective time; trigger checks transitions and cancellation rules |
| Identity | recovery_code_attempts | id, username_hash, address_hash, attempted_at. Failed entries only; rolling counts are 10 per username hash and 30 per address hash in 24 hours |
| Identity | sign_in_username_buckets | username_hash, failed_logins, last_failed_at, next_allowed_at. Unknown usernames only |
| Identity | auth_rate_limits | scope, key_hash, window_start, count, blocked_until. Fixed windows and one-hour blocks; keyed hashes only |
| Ledger | accounts | id, user_id, name, type, currency, status, description, withdrawal_fee, credit_limit, due_day. Types CASH, BANK, EWALLET, CARD; BANK requires fee >= 0; CARD allows optional positive credit_limit and due_day 1–31; non-cards have neither. Unique `(user_id, id)` and `(user_id, id, currency)` |
| Ledger | categories | id, user_id, name, kind, parent_id, archived_at. `user_id` always set (built-ins are copied per user); same-user parent FK; kind INCOME or EXPENSE; trigger blocks cycles, mixed kinds and kind changes once used; unique name per parent/kind |
| Ledger | tags | id, user_id, name. Unique per user; composite `(user_id, id)` key |
| Ledger | ledger_accounts | id, user_id, kind, currency, account_id, category_id, system_code. Exactly one owner; kind must match; composite FKs to accounts and categories enforce same user and currency; one account ledger per account, one category ledger per user/category/currency, one system ledger per user/code/currency |
| Ledger | transactions | id, user_id, type, status, effective_date, posted_at, idempotency_key, request_hash, correction_id, original_transaction_id, payee, notes, fx_rate, fx_rate_date, fx_rate_source. Types OPENING_BALANCE, INCOME, EXPENSE, TRANSFER, REFUND, REVERSAL; status DRAFT or POSTED; unique `(user_id, id)` and `(user_id, idempotency_key)`; composite FK to original transaction in the same user; REVERSAL requires an original, other non-refund types forbid one; FX fields complete or all empty |
| Ledger | transaction_drafts | id, user_id, payload (jsonb object, at most 16 KB), created_at, updated_at. No postings and no ledger effect; user-owned; deleted atomically when posted |
| Ledger | postings | id, user_id, transaction_id, ledger_account_id, amount, currency. Amount <> 0; composite FKs to transaction and ledger account include user and currency; decimal scale checked by trigger; immutable after the transaction is posted |
| Ledger | transaction_tags | user_id, transaction_id, tag_id. Composite FKs to transaction and tag including user; immutable after posting |
| Budgeting | budgets | id, user_id, category_id, month, limit_amount, currency. Currency explicit; positive limit with currency scale; expense category only; unique `(user_id, month, category_id)` with NULLS NOT DISTINCT (overall budget has null category) |
| Currency | exchange_rates | id, user_id, base, quote, rate_date, rate, source. `user_id` set exactly for MANUAL rates; base <> quote; rate > 0; unique manual per user/pair/date and fetched per pair/date/source |
| Platform | idempotency_keys | user_id, scope, key, request_hash, response_status, resource_id, response_body, created_at, expires_at. Primary key `(user_id, scope, key)`; 7-day expiry; stores the first response |
| Audit | audit_events | id, actor_id, action, target_type, target_id, outcome, request_id, address_hash, metadata, occurred_at. Outcome SUCCESS, FAILURE or DENIED; no FK to users; append-only trigger; eraser may only null actor and target identity; audit_maintenance may delete rows older than 12 months |
| External | erasure_journal | user_id, erased_at. Stored outside primary database backups; used to re-erase after a restore |

## 4. What the database enforces

**Ownership.** Composite foreign keys, not application filters alone, tie every row to one user:

- `ledger_accounts (user_id, account_id, currency)` references `accounts (user_id, id, currency)`, and `(user_id, category_id)` references `categories (user_id, id)`. A user cannot attach their ledger account to another user's account or private category, and a category ledger cannot be used by a ledger account with the wrong currency.
- `transactions (user_id, original_transaction_id)` references `transactions (user_id, id)`, so user 2 cannot reverse or refund user 1's transaction.
- `postings (user_id, transaction_id)` and `(user_id, ledger_account_id, currency)` reference the owning transaction and ledger account.
- `transaction_tags (user_id, transaction_id)` and `(user_id, tag_id)` reference the owning transaction and tag, so another user's tag cannot be attached.
- `budgets (user_id, category_id)` references the user's own categories.
- Built-in categories are copied to each user at signup, so there is no shared-category exception to these foreign keys.

**Accounts and categories.** `guard_account` checks currency decimal scale on fees and credit limits, rejects changing type or currency once the account has a ledger account, and allows ACTIVE → ARCHIVED only when the posted balance is zero. `guard_posting` rejects postings to archived accounts (including reversals and refunds until unarchived). `guard_category` rejects cycles by walking the parent chain, rejects a kind different from the parent, and fixes kind once a category has ledger accounts or children.

**Posting and immutability.** Transactions are inserted only as DRAFT. Posting is a DRAFT → POSTED update; `guard_transaction` then checks:

- at least two postings; per-currency sum zero; currency decimal scale; no archived account;
- only cross-currency TRANSFER may span currencies, and it must store rate, date and source; other types must not carry rate fields;
- OPENING_BALANCE has exactly one account posting and one OPENING_EQUITY posting in one currency;
- INCOME and EXPENSE have a matching category posting;
- REVERSAL points to a posted non-reversal, locks the original row, keeps the original effective date, mirrors each original ledger posting exactly (FULL OUTER JOIN on ledger account and currency), is blocked while any linked refund is not itself reversed, and is allowed only once by partial unique index `one_reversal`;
- linked REFUND points to a posted EXPENSE, locks the original row, uses the purchase currency only, credits an account and debits the same expense categories as the purchase, and keeps the sum of unreversed linked refunds within the original purchase amount; unlinked REFUND requires an expense category posting and is the path for money returned in another currency;
- effective dates are between 1 January 2000 and today in the user's time zone; `posted_at` is set at posting.

`guard_posting` and `guard_transaction_tag` lock the transaction `FOR SHARE` and reject inserts, updates and deletes once posted (except eraser deletes during erasure). `one_reversal` prevents double reversals; the `FOR UPDATE` lock on the original in `guard_transaction` serialises simultaneous refunds and reversals even if application code forgets to lock.

**Idempotency.** The Posting Engine inserts the `idempotency_keys` row in the same database transaction as the create or post. The primary key rejects a concurrent duplicate; the API compares `request_hash` and returns the stored first response, or 409 Conflict when the hash differs. The unique key on `transactions (user_id, idempotency_key)` backs single-transaction creates. Correction requests store both resulting transaction IDs in `response_body`. Keys expire after 7 days and are purged daily.

**Rules checked in application code.** The database does not verify passwords, Argon2id timing, dummy hashes, token secrecy, rate-limit arithmetic, the device token at reset completion, or that the payload in `transaction_drafts` is well formed beyond being an object of at most 16 KB. The Identity module owns those, with the tests in section 8. Draft payload fields are validated again, including ownership and archived status, when the Posting Engine converts them.

**Trusted-device reset.** `device_reset_requests` allows one PENDING row per user. The trigger enforces `effective_at = created_at + 48 hours` and `expires_at = effective_at + 7 days`, requires the device to belong to the same user, forbids completion before the effective time or after expiry, and checks cancellation by reauthenticated pre-existing session: the session must belong to the user, be created before the request, not be revoked, and have reauthenticated within the previous 15 minutes. Cancellation by password sign-in or recovery-code use is recorded as a reason without a session ID and is performed atomically by Identity. On completion, Identity updates the password, marks the request COMPLETED, revokes all sessions and devices, revokes and reissues recovery codes and writes audit in one transaction. An hourly job moves PENDING rows past `expires_at` to EXPIRED.

**Audit.** `guard_audit` rejects all updates and deletes from the app role. `eraser` may only null `actor_id` and `target_id` while leaving action, target type, outcome, request context, metadata and time unchanged. `audit_maintenance` may delete rows older than 12 months. Audit rows carry `outcome`, `request_id` and a keyed `address_hash`, never passwords, codes, tokens or answers.

## 5. Queries

Balance:

```sql
SELECT COALESCE(SUM(p.amount), 0) AS balance
FROM postings p
JOIN transactions t ON t.id = p.transaction_id
WHERE p.ledger_account_id = $1
  AND p.user_id = $2
  AND t.status = 'POSTED';
```

This returns one currency because each ledger account has one. Category spending covers a parent category and its subcategories; the cycle trigger keeps the walk finite (UNION is extra defense):

```sql
WITH RECURSIVE category_tree AS (
  SELECT id FROM categories WHERE id = $1 AND user_id = $2
  UNION
  SELECT c.id FROM categories c
  JOIN category_tree ct ON c.parent_id = ct.id
  WHERE c.user_id = $2
)
SELECT p.currency, t.effective_date, SUM(p.amount) AS amount
FROM postings p
JOIN transactions t ON t.id = p.transaction_id
JOIN ledger_accounts l ON l.id = p.ledger_account_id
WHERE l.category_id IN (SELECT id FROM category_tree)
  AND p.user_id = $2 AND t.status = 'POSTED'
  AND t.effective_date >= $3 AND t.effective_date < $4
GROUP BY p.currency, t.effective_date;
```

Budget progress uses the budget's own currency: convert each transaction-date currency total to `budgets.currency` at the transaction-date rate, sum without intermediate rounding, and round half-up at the end. Overall budgets pass no category id and sum all expense categories.

Rate lookup: latest rate on or before the date, with a manual rate winning over a fetched rate for the same pair and date:

```sql
SELECT rate, rate_date, source
FROM exchange_rates
WHERE base = $1 AND quote = $2 AND rate_date <= $3
  AND (user_id = $4 OR user_id IS NULL)
ORDER BY rate_date DESC, (user_id IS NOT NULL) DESC, fetched_at DESC
LIMIT 1;
```

Indexes: postings `(ledger_account_id)` and `(transaction_id)`; transactions `(user_id, effective_date)`; sessions `(user_id, expires_at)`; trusted devices `(user_id, expires_at)`; recovery code attempts `(username_hash, attempted_at)` and `(address_hash, attempted_at)`; sign-in buckets `(last_failed_at)`; idempotency keys `(expires_at)`; audit events `(occurred_at)`.

## 6. Deletion, retention and migrations

- **Erasure:** runs under the `eraser` role, children first or through cascades, deletes the user's data and writes `(user_id, erased_at)` to the external erasure journal. Audit events are updated only to null `actor_id` and `target_id`.
- **Restore:** after any restore from backup or point-in-time recovery, re-apply every erasure in the journal newer than the restore target (safest: all entries). This prevents a restored backup from resurrecting erased users. Test this in the restore drill.
- **Retention:** rate-limit rows, attempt rows, sign-in buckets and revoked/expired session or device rows are purged after 30 days; idempotency keys after 7 days; audit events after 12 months by `audit_maintenance`; daily backups 30 days; point-in-time recovery 7 days. Manual rates, preferences and other user rows are erased with the user.
- **Migrations:** Prisma manages the tables. Triggers, composite foreign keys, partial indexes and `NULLS NOT DISTINCT` indexes go in hand-written SQL migrations, because Prisma's schema language does not express them.
- **Schema changes** that touch these triggers must rerun the full bad-operation suite below.

## 7. Tests

The Appendix A DDL was exercised before adoption with a seed of two users and all of these cases. Every expected rejection was rejected and every valid flow was accepted:

- **Cross-user:** ledger account with another user's category; user 2 reversing user 1's transaction; tag from another user on a transaction; posting against another user's ledger account; posting with a currency that does not match its ledger account.
- **Accounts:** archiving with a non-zero balance; posting to an archived account; changing a used cash account to a card; changing a used account's currency; zero-amount posting.
- **Categories and dates:** category cycle; amount with more decimals than the currency allows; year 2099 date; date before 2000; future date in the user's time zone.
- **Posting and corrections:** unbalanced transaction; reversal of a reversal; reversal that does not mirror the original; reversal with a different effective date; second reversal of the same transaction; reversal while a linked refund is unreversed; refund over the remaining purchase; linked refund in another currency; linked refund to a different category; unlinked refund without an expense category; refund of a reversed purchase.
- **Budgets and rates:** duplicate budget for the same month and category; budget on an income category; budget limit with too many decimals; exchange rate with base equal to quote; zero or negative rate; manual rate without a user; fetched rate with a user.
- **Idempotency and audit:** duplicate `(user_id, scope, key)` rejected at the database; API returns first result or 409 by comparing hashes; audit update and delete rejected.
- **Sessions and recovery:** session expiring after its absolute expiry; second pending device reset for one user; completion before 48 hours; cancellation by a session created after the request; accepted cancellation by a pre-existing reauthenticated session; completion after the 48-hour wait; expiration after seven days.
- **Concurrency (CI):** two simultaneous linked refunds cannot exceed the purchase; two simultaneous reversals produce one reversal; simultaneous posts with the same idempotency key produce one result; simultaneous device reset completions produce one completion.

Every rule in section 3 and 4 needs a test that tries to break it, including valid-flow tests so the triggers do not block legitimate refunds, corrections, cross-currency transfers, unlinked refunds or reversals after refunds are reversed.

## Appendix A: Core DDL

-- IRONVEIL core schema (tested in PGlite/PostgreSQL)
CREATE TABLE currencies (
  code char(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  decimal_places smallint NOT NULL CHECK (decimal_places BETWEEN 0 AND 4)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL CHECK (char_length(username) BETWEEN 1 AND 64),
  password_hash text NOT NULL,
  reporting_currency char(3) NOT NULL REFERENCES currencies(code),
  time_zone text NOT NULL DEFAULT 'UTC',
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  failed_logins integer NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  last_failed_login_at timestamptz,
  login_next_allowed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deletion_requested_at timestamptz,
  deletion_effective_at timestamptz,
  CONSTRAINT users_deletion_pair CHECK (
    (deletion_requested_at IS NULL) = (deletion_effective_at IS NULL)),
  CONSTRAINT users_deletion_grace CHECK (
    deletion_effective_at IS NULL OR deletion_effective_at = deletion_requested_at + interval '30 days')
);
CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username));

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('CASH', 'BANK', 'EWALLET', 'CARD')),
  currency char(3) NOT NULL REFERENCES currencies(code),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  description text,
  withdrawal_fee numeric(19,4),
  credit_limit numeric(19,4),
  due_day smallint,
  CONSTRAINT accounts_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT accounts_user_id_id_currency_key UNIQUE (user_id, id, currency),
  CONSTRAINT accounts_fee_only_bank CHECK (
    (type = 'BANK' AND withdrawal_fee IS NOT NULL AND withdrawal_fee >= 0)
    OR (type <> 'BANK' AND withdrawal_fee IS NULL)),
  CONSTRAINT accounts_card_fields CHECK (
    (type = 'CARD' AND (credit_limit IS NULL OR credit_limit > 0)
      AND (due_day IS NULL OR due_day BETWEEN 1 AND 31))
    OR (type <> 'CARD' AND credit_limit IS NULL AND due_day IS NULL))
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('INCOME', 'EXPENSE')),
  parent_id uuid,
  archived_at timestamptz,
  CONSTRAINT categories_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT categories_parent_fk FOREIGN KEY (user_id, parent_id)
    REFERENCES categories (user_id, id),
  CONSTRAINT categories_parent_not_self CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX categories_unique_name ON categories (user_id, parent_id, name, kind) NULLS NOT DISTINCT;

CREATE TABLE tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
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
    REFERENCES accounts (user_id, id, currency),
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
  idempotency_key text,
  request_hash bytea,
  correction_id uuid,
  original_transaction_id uuid,
  payee text,
  notes text,
  fx_rate numeric(20,10),
  fx_rate_date date,
  fx_rate_source text,
  CONSTRAINT transactions_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT transactions_user_id_idempotency_key UNIQUE (user_id, idempotency_key),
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
  CONSTRAINT transactions_idempotency_pair CHECK (
    (idempotency_key IS NULL) = (request_hash IS NULL))
);

CREATE TABLE transaction_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 16384),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transaction_drafts_user_id_id_key UNIQUE (user_id, id)
);

CREATE TABLE postings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  ledger_account_id uuid NOT NULL,
  amount numeric(19,4) NOT NULL CHECK (amount <> 0),
  currency char(3) NOT NULL REFERENCES currencies(code),
  CONSTRAINT postings_transaction_fk FOREIGN KEY (user_id, transaction_id)
    REFERENCES transactions (user_id, id) ON DELETE CASCADE,
  CONSTRAINT postings_ledger_fk FOREIGN KEY (user_id, ledger_account_id, currency)
    REFERENCES ledger_accounts (user_id, id, currency)
);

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
  limit_amount numeric(19,4) NOT NULL CHECK (limit_amount > 0),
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
  rate_date date NOT NULL,
  rate numeric(20,10) NOT NULL CHECK (rate > 0),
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
  response_status smallint,
  resource_id uuid,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  PRIMARY KEY (user_id, scope, key)
);

CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE', 'DENIED')),
  request_id uuid,
  address_hash bytea,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_occurred_at ON audit_events (occurred_at);

CREATE TABLE recovery_codes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT recovery_codes_user_hash_key UNIQUE (user_id, code_hash)
);
CREATE INDEX recovery_codes_active ON recovery_codes (user_id) WHERE revoked_at IS NULL;

CREATE TABLE trusted_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid REFERENCES trusted_devices(id) ON DELETE SET NULL,
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  reauthenticated_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT sessions_expiry_order CHECK (expires_at <= absolute_expires_at),
  CONSTRAINT sessions_absolute_after_creation CHECK (absolute_expires_at > created_at)
);

CREATE TABLE device_reset_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES trusted_devices(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  effective_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IN ('REAUTH_SESSION', 'PASSWORD_SIGNIN', 'RECOVERY_CODE')),
  cancelled_by_session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
  CONSTRAINT device_reset_wait CHECK (effective_at = created_at + interval '48 hours'),
  CONSTRAINT device_reset_expiry CHECK (expires_at > effective_at),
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

CREATE TABLE recovery_code_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username_hash bytea NOT NULL,
  address_hash bytea NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recovery_code_attempts_username ON recovery_code_attempts (username_hash, attempted_at);
CREATE INDEX recovery_code_attempts_address ON recovery_code_attempts (address_hash, attempted_at);

CREATE TABLE sign_in_username_buckets (
  username_hash bytea PRIMARY KEY,
  failed_logins integer NOT NULL CHECK (failed_logins >= 0),
  last_failed_at timestamptz,
  next_allowed_at timestamptz
);
CREATE INDEX sign_in_buckets_last ON sign_in_username_buckets (last_failed_at);

CREATE TABLE auth_rate_limits (
  scope text NOT NULL,
  key_hash bytea NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  blocked_until timestamptz,
  PRIMARY KEY (scope, key_hash, window_start)
);

-- ===================== trigger functions =====================

CREATE OR REPLACE FUNCTION guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dp smallint;
  acct_balance numeric(19,4);
BEGIN
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.withdrawal_fee IS NOT NULL AND NEW.withdrawal_fee <> round(NEW.withdrawal_fee, dp) THEN
    RAISE EXCEPTION 'withdrawal fee has too many decimal places for %', NEW.currency;
  END IF;
  IF NEW.credit_limit IS NOT NULL AND NEW.credit_limit <> round(NEW.credit_limit, dp) THEN
    RAISE EXCEPTION 'credit limit has too many decimal places for %', NEW.currency;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.type <> OLD.type OR NEW.currency <> OLD.currency)
       AND EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.account_id = OLD.id) THEN
      RAISE EXCEPTION 'account type and currency are fixed once a ledger account exists';
    END IF;
    IF OLD.status = 'ACTIVE' AND NEW.status = 'ARCHIVED' THEN
      SELECT COALESCE(SUM(p.amount), 0) INTO acct_balance
      FROM ledger_accounts l JOIN postings p ON p.ledger_account_id = l.id
      WHERE l.account_id = OLD.id;
      IF acct_balance <> 0 THEN
        RAISE EXCEPTION 'account can be archived only at a zero balance';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_account BEFORE INSERT OR UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account();

CREATE OR REPLACE FUNCTION guard_category() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_kind text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind THEN
    IF EXISTS (SELECT 1 FROM ledger_accounts WHERE category_id = OLD.id)
       OR EXISTS (SELECT 1 FROM categories WHERE user_id = OLD.user_id AND parent_id = OLD.id) THEN
      RAISE EXCEPTION 'category kind is fixed once used or with children';
    END IF;
  END IF;
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN RAISE EXCEPTION 'category cannot be its own parent'; END IF;
    SELECT kind INTO parent_kind FROM categories WHERE user_id = NEW.user_id AND id = NEW.parent_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'parent category not found for user'; END IF;
    IF parent_kind <> NEW.kind THEN RAISE EXCEPTION 'subcategory must have the same kind as its parent'; END IF;
    IF EXISTS (
      WITH RECURSIVE ancestors(id) AS (
        SELECT NEW.parent_id
        UNION
        SELECT c.parent_id FROM categories c JOIN ancestors a ON c.id = a.id
        WHERE c.user_id = NEW.user_id AND c.parent_id IS NOT NULL
      )
      SELECT 1 FROM ancestors WHERE id = NEW.id
    ) THEN
      RAISE EXCEPTION 'category cycle detected';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_category BEFORE INSERT OR UPDATE ON categories
  FOR EACH ROW EXECUTE FUNCTION guard_category();

CREATE OR REPLACE FUNCTION guard_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tz text;
  local_today date;
  posting_count integer;
  ccy_count integer;
  orig_ccy_count integer;
  orig_ccy char(3);
  orig_amount numeric(19,4);
  refund_amount numeric(19,4);
  previous_refunds numeric(19,4);
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'posted transactions are immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' THEN
    RAISE EXCEPTION 'posted transactions are immutable';
  END IF;
  SELECT time_zone INTO tz FROM users WHERE id = NEW.user_id;
  local_today := (now() AT TIME ZONE COALESCE(tz, 'UTC'))::date;
  IF NEW.effective_date < DATE '2000-01-01' OR NEW.effective_date > local_today THEN
    RAISE EXCEPTION 'effective date % outside allowed range (2000-01-01 to %)', NEW.effective_date, local_today;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.posted_at IS NOT NULL THEN
      RAISE EXCEPTION 'transactions must be inserted as draft without posted_at';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE while DRAFT
  IF NEW.user_id <> OLD.user_id OR NEW.type <> OLD.type THEN
    RAISE EXCEPTION 'transaction user and type are fixed';
  END IF;
  IF NEW.status = 'DRAFT' THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'invalid status transition';
  END IF;
  SELECT count(*) INTO posting_count FROM postings WHERE transaction_id = NEW.id;
  IF posting_count < 2 THEN RAISE EXCEPTION 'at least two postings required'; END IF;
  IF EXISTS (SELECT 1 FROM postings WHERE transaction_id = NEW.id GROUP BY currency HAVING sum(amount) <> 0) THEN
    RAISE EXCEPTION 'unbalanced transaction';
  END IF;
  SELECT count(DISTINCT currency) INTO ccy_count FROM postings WHERE transaction_id = NEW.id;
  IF EXISTS (
    SELECT 1 FROM postings p JOIN currencies c ON c.code = p.currency
    WHERE p.transaction_id = NEW.id AND p.amount <> round(p.amount, c.decimal_places)
  ) THEN RAISE EXCEPTION 'amount has too many decimal places for its currency'; END IF;
  IF EXISTS (
    SELECT 1 FROM postings p
    JOIN ledger_accounts l ON l.id = p.ledger_account_id
    JOIN accounts a ON a.id = l.account_id
    WHERE p.transaction_id = NEW.id AND a.status <> 'ACTIVE'
  ) THEN RAISE EXCEPTION 'posting to an archived account'; END IF;
  IF NEW.type = 'TRANSFER' AND ccy_count > 1 THEN
    IF NEW.fx_rate IS NULL OR NEW.fx_rate_date IS NULL OR NEW.fx_rate_source IS NULL THEN
      RAISE EXCEPTION 'cross-currency transfer requires rate, date and source';
    END IF;
  ELSIF ccy_count > 1 THEN
    RAISE EXCEPTION 'only cross-currency transfers may span currencies';
  ELSIF NEW.fx_rate IS NOT NULL THEN
    RAISE EXCEPTION 'rate fields apply only to a cross-currency transfer';
  END IF;

  IF NEW.type = 'OPENING_BALANCE' THEN
    IF posting_count <> 2 OR ccy_count <> 1
       OR (SELECT count(*) FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
           WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT') <> 1
       OR (SELECT count(*) FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
           WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' AND l.system_code = 'OPENING_EQUITY') <> 1
    THEN RAISE EXCEPTION 'opening balance must have one account posting and one opening equity posting'; END IF;
  END IF;

  IF NEW.type = 'INCOME' OR NEW.type = 'EXPENSE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = NEW.type
    ) THEN RAISE EXCEPTION '% requires a matching category posting', NEW.type; END IF;
  END IF;

  IF NEW.type = 'REVERSAL' THEN
    PERFORM 1 FROM transactions
      WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1 FROM transactions o
      WHERE o.user_id = NEW.user_id AND o.id = NEW.original_transaction_id
        AND o.status = 'POSTED' AND o.type <> 'REVERSAL'
    ) THEN RAISE EXCEPTION 'reversal needs a posted non-reversal original'; END IF;
    IF NEW.effective_date <> (SELECT effective_date FROM transactions WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id) THEN
      RAISE EXCEPTION 'reversal must keep the original effective date';
    END IF;
    IF EXISTS (
      WITH orig AS (
        SELECT ledger_account_id, currency, sum(amount) AS total
        FROM postings WHERE transaction_id = NEW.original_transaction_id
        GROUP BY ledger_account_id, currency
      ), rev AS (
        SELECT ledger_account_id, currency, sum(amount) AS total
        FROM postings WHERE transaction_id = NEW.id
        GROUP BY ledger_account_id, currency
      )
      SELECT 1 FROM orig FULL OUTER JOIN rev USING (ledger_account_id, currency)
      WHERE orig.total IS DISTINCT FROM (-rev.total)
    ) THEN RAISE EXCEPTION 'reversal must mirror original postings'; END IF;
    IF EXISTS (
      SELECT 1 FROM transactions r
      WHERE r.user_id = NEW.user_id AND r.original_transaction_id = NEW.original_transaction_id
        AND r.type = 'REFUND' AND r.status = 'POSTED'
        AND NOT EXISTS (
          SELECT 1 FROM transactions rr
          WHERE rr.user_id = NEW.user_id AND rr.original_transaction_id = r.id
            AND rr.type = 'REVERSAL' AND rr.status = 'POSTED')
    ) THEN RAISE EXCEPTION 'reverse linked refunds first'; END IF;
  END IF;

  IF NEW.type = 'REFUND' AND NEW.original_transaction_id IS NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'EXPENSE' AND p.amount < 0
    ) THEN RAISE EXCEPTION 'unlinked refund needs an expense category posting'; END IF;
  END IF;

  IF NEW.type = 'REFUND' AND NEW.original_transaction_id IS NOT NULL THEN
    PERFORM 1 FROM transactions
      WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1 FROM transactions o
      WHERE o.user_id = NEW.user_id AND o.id = NEW.original_transaction_id
        AND o.status = 'POSTED' AND o.type = 'EXPENSE'
    ) THEN RAISE EXCEPTION 'linked refund needs a posted expense original'; END IF;
    IF EXISTS (
      SELECT 1 FROM transactions rv
      WHERE rv.user_id = NEW.user_id AND rv.original_transaction_id = NEW.original_transaction_id
        AND rv.type = 'REVERSAL' AND rv.status = 'POSTED'
    ) THEN RAISE EXCEPTION 'cannot refund a reversed purchase'; END IF;
    SELECT count(DISTINCT currency), min(currency::text)::char(3)
      INTO orig_ccy_count, orig_ccy
      FROM postings WHERE transaction_id = NEW.original_transaction_id;
    IF orig_ccy_count <> 1 THEN RAISE EXCEPTION 'original expense must be in one currency'; END IF;
    IF ccy_count <> 1 OR (SELECT min(currency::text)::char(3) FROM postings WHERE transaction_id = NEW.id) <> orig_ccy THEN
      RAISE EXCEPTION 'linked refund must use the purchase currency';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
    ) THEN RAISE EXCEPTION 'linked refund cannot touch system accounts'; END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND NOT EXISTS (
          SELECT 1 FROM postings op JOIN ledger_accounts ol ON ol.id = op.ledger_account_id
          WHERE op.transaction_id = NEW.original_transaction_id AND ol.kind = 'CATEGORY'
            AND ol.category_id = l.category_id AND op.currency = p.currency)
    ) THEN RAISE EXCEPTION 'linked refund must use the purchase categories'; END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id
        AND ((l.kind = 'CATEGORY' AND (p.amount >= 0 OR c.kind <> 'EXPENSE'))
          OR (l.kind = 'ACCOUNT' AND p.amount <= 0))
    ) THEN RAISE EXCEPTION 'linked refund must debit an account and credit an expense category'; END IF;
    SELECT COALESCE(SUM(p.amount), 0) INTO orig_amount
      FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.original_transaction_id AND l.kind = 'CATEGORY';
    IF orig_amount <= 0 THEN RAISE EXCEPTION 'original expense has no amount'; END IF;
    SELECT COALESCE(SUM(p.amount), 0) INTO refund_amount
      FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY';
    refund_amount := -refund_amount;
    IF refund_amount <= 0 THEN RAISE EXCEPTION 'refund amount must be positive'; END IF;
    SELECT COALESCE(SUM(x.amt), 0) INTO previous_refunds
      FROM (
        SELECT -SUM(p.amount) AS amt
        FROM transactions r
        JOIN postings p ON p.transaction_id = r.id
        JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE r.user_id = NEW.user_id AND r.original_transaction_id = NEW.original_transaction_id
          AND r.type = 'REFUND' AND r.status = 'POSTED' AND l.kind = 'CATEGORY'
          AND NOT EXISTS (
            SELECT 1 FROM transactions rr
            WHERE rr.user_id = r.user_id AND rr.original_transaction_id = r.id
              AND rr.type = 'REVERSAL' AND rr.status = 'POSTED')
        GROUP BY r.id
      ) x;
    IF previous_refunds + refund_amount > orig_amount THEN
      RAISE EXCEPTION 'linked refunds exceed the purchase amount';
    END IF;
  END IF;

  NEW.posted_at := COALESCE(NEW.posted_at, now());
  RETURN NEW;
END $$;
CREATE TRIGGER guard_transaction BEFORE INSERT OR UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION guard_transaction();

CREATE OR REPLACE FUNCTION guard_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'posted records are immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'posted records are immutable'; END IF;
  END IF;
  SELECT status INTO tx_status FROM transactions WHERE id = NEW.transaction_id FOR SHARE;
  IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'posted records are immutable'; END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_accounts l JOIN accounts a ON a.id = l.account_id
    WHERE l.id = NEW.ledger_account_id AND a.status <> 'ACTIVE'
  ) THEN RAISE EXCEPTION 'posting to an archived account'; END IF;
  IF EXISTS (
    SELECT 1 FROM currencies c
    WHERE c.code = NEW.currency AND NEW.amount <> round(NEW.amount, c.decimal_places)
  ) THEN RAISE EXCEPTION 'amount has too many decimal places for %', NEW.currency; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_posting BEFORE INSERT OR UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION guard_posting();

CREATE OR REPLACE FUNCTION guard_transaction_tag() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'tags on a posted transaction are immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'tags on a posted transaction are immutable'; END IF;
  END IF;
  SELECT status INTO tx_status FROM transactions WHERE id = NEW.transaction_id FOR SHARE;
  IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'tags on a posted transaction are immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_transaction_tag BEFORE INSERT OR UPDATE OR DELETE ON transaction_tags
  FOR EACH ROW EXECUTE FUNCTION guard_transaction_tag();

CREATE OR REPLACE FUNCTION guard_budget() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dp smallint;
  cat_kind text;
BEGIN
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.limit_amount <> round(NEW.limit_amount, dp) THEN
    RAISE EXCEPTION 'budget limit has too many decimal places for %', NEW.currency;
  END IF;
  IF NEW.category_id IS NOT NULL THEN
    SELECT kind INTO cat_kind FROM categories WHERE user_id = NEW.user_id AND id = NEW.category_id;
    IF cat_kind <> 'EXPENSE' THEN RAISE EXCEPTION 'budgets apply to expense categories'; END IF;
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
    IF NEW.status <> 'PENDING' THEN RAISE EXCEPTION 'request must start pending'; END IF;
    IF NEW.effective_at <> NEW.created_at + interval '48 hours' THEN RAISE EXCEPTION 'device reset wait is 48 hours'; END IF;
    IF NEW.expires_at <> NEW.effective_at + interval '7 days' THEN RAISE EXCEPTION 'device reset expires 7 days after the effective time'; END IF;
    IF NOT EXISTS (SELECT 1 FROM trusted_devices WHERE id = NEW.device_id AND user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'trusted device does not belong to user';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'closed device reset cannot change'; END IF;
    IF NEW.status = 'COMPLETED' THEN
      IF now() < OLD.effective_at THEN RAISE EXCEPTION 'device reset cannot complete before 48 hours'; END IF;
      IF now() > OLD.expires_at THEN RAISE EXCEPTION 'device reset has expired'; END IF;
      IF NEW.completed_at IS NULL THEN RAISE EXCEPTION 'completed_at required'; END IF;
    ELSIF NEW.status = 'CANCELLED' THEN
      IF NEW.cancel_reason = 'REAUTH_SESSION' THEN
        SELECT created_at, reauthenticated_at, revoked_at INTO s
          FROM sessions WHERE id = NEW.cancelled_by_session_id AND user_id = NEW.user_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'cancelling session not found'; END IF;
        IF s.created_at >= OLD.created_at THEN RAISE EXCEPTION 'only a session created before the request may cancel'; END IF;
        IF s.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'session is revoked'; END IF;
        IF s.reauthenticated_at IS NULL OR s.reauthenticated_at < now() - interval '15 minutes' THEN
          RAISE EXCEPTION 'recent reauthentication required';
        END IF;
      ELSIF NEW.cancel_reason IN ('PASSWORD_SIGNIN', 'RECOVERY_CODE') THEN
        IF NEW.cancelled_by_session_id IS NOT NULL THEN RAISE EXCEPTION 'no session reference for this cancellation reason'; END IF;
      ELSE
        RAISE EXCEPTION 'invalid cancel reason';
      END IF;
    ELSIF NEW.status = 'EXPIRED' THEN
      IF now() <= OLD.expires_at THEN RAISE EXCEPTION 'device reset not yet expired'; END IF;
    ELSE
      RAISE EXCEPTION 'invalid device reset transition';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_device_reset BEFORE INSERT OR UPDATE ON device_reset_requests
  FOR EACH ROW EXECUTE FUNCTION guard_device_reset();

CREATE OR REPLACE FUNCTION guard_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF current_user = 'eraser'
       AND NEW.action = OLD.action
       AND NEW.target_type = OLD.target_type
       AND NEW.outcome = OLD.outcome
       AND NEW.request_id IS NOT DISTINCT FROM OLD.request_id
       AND NEW.address_hash IS NOT DISTINCT FROM OLD.address_hash
       AND NEW.metadata = OLD.metadata
       AND NEW.occurred_at = OLD.occurred_at
       AND NEW.actor_id IS NULL AND NEW.target_id IS NULL
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'audit events are append-only';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'audit_maintenance' AND OLD.occurred_at < now() - interval '12 months' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit events are append-only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_audit BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guard_audit();

-- ===================== token/attempt constraints =====================

ALTER TABLE recovery_codes
  ADD CONSTRAINT recovery_codes_used_or_revoked CHECK (NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL));
CREATE INDEX sessions_user_expiry ON sessions (user_id, expires_at);
CREATE INDEX trusted_devices_user_expiry ON trusted_devices (user_id, expires_at);
CREATE INDEX postings_ledger_account ON postings (ledger_account_id);
CREATE INDEX postings_transaction ON postings (transaction_id);
CREATE INDEX transactions_user_date ON transactions (user_id, effective_date);
CREATE INDEX recovery_code_attempts_time ON recovery_code_attempts (attempted_at);
CREATE INDEX idempotency_expiry ON idempotency_keys (expires_at);
