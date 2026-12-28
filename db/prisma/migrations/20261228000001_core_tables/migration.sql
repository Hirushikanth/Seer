-- Seer V0.2 core tables, indexes, composite/deferred constraints and service tables.
-- Canonical source: schema/seer-v0.2.sql part 1. Reference-data seeding is in
-- 20261228000002_reference_data; trigger functions in 20261228000003_triggers;
-- roles, grants, RLS policies and the erasure function in 20261228000004_roles_rls.

CREATE TABLE currencies (
  code char(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  decimal_places smallint NOT NULL CHECK (decimal_places BETWEEN 0 AND 4)
);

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

