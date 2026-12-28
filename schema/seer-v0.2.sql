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
CREATE POLICY rate_insert_fetched ON exchange_rates FOR INSERT TO lifecycle_worker
  WITH CHECK (user_id IS NULL AND source <> 'MANUAL');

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
