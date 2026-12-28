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

-- Prisma creates its own _prisma_migrations ledger before applying migrations. It is not part
-- of the canonical schema: revoke any privilege granted by the ALL TABLES statement above.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE _prisma_migrations FROM PUBLIC, app_user, app_auth, lifecycle_worker, eraser, audit_maintenance;
  END IF;
END $$;
