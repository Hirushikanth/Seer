// Verify the database state produced by `prisma migrate deploy` (the hand-written SQL migrations).
// Usage: DATABASE_URL=postgresql://owner:...@host:5432/db node db/scripts/verify-schema.mjs
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required (owner/migration credential).');
  process.exit(2);
}

const CANONICAL_TABLES = [
  'accounts', 'audit_event_types', 'audit_events', 'audit_metadata_keys', 'auth_rate_limits',
  'budgets', 'categories', 'corrections', 'currencies', 'device_reset_requests', 'erasure_jobs',
  'exchange_rates', 'idempotency_keys', 'job_runs', 'ledger_accounts', 'postings',
  'privacy_requests', 'recovery_code_attempts', 'recovery_codes', 'sessions',
  'sign_in_attempt_buckets', 'tags', 'transaction_drafts', 'transaction_tags', 'transactions',
  'trusted_devices', 'users',
];

const RLS_TABLES = [
  'accounts', 'audit_events', 'auth_rate_limits', 'budgets', 'categories', 'corrections',
  'device_reset_requests', 'erasure_jobs', 'exchange_rates', 'idempotency_keys', 'job_runs',
  'ledger_accounts', 'postings', 'privacy_requests', 'recovery_code_attempts', 'recovery_codes',
  'sessions', 'sign_in_attempt_buckets', 'tags', 'transaction_drafts', 'transaction_tags',
  'transactions', 'trusted_devices', 'users',
];

const NO_RLS_TABLES = ['audit_event_types', 'audit_metadata_keys', 'currencies'];

const TRIGGERS = [
  'accounts_create_ledger', 'corrections_validate', 'guard_account', 'guard_audit', 'guard_budget',
  'guard_category', 'guard_correction', 'guard_device_reset', 'guard_erasure_job',
  'guard_erasure_job_delete', 'guard_ledger_account', 'guard_posting', 'guard_privacy_request',
  'guard_tag', 'guard_transaction', 'guard_transaction_tag', 'guard_user',
];

const FUNCTIONS = [
  'app_user_id', 'check_correction', 'create_account_ledger', 'erase_user_data', 'guard_account',
  'guard_audit', 'guard_budget', 'guard_category', 'guard_correction', 'guard_device_reset',
  'guard_erasure_job', 'guard_erasure_job_delete', 'guard_ledger_account', 'guard_posting',
  'guard_privacy_request', 'guard_tag', 'guard_transaction', 'guard_transaction_tag', 'guard_user',
  'seed_builtin_categories',
];

const ROLES = {
  app_user: { login: false, bypassrls: false },
  app_auth: { login: false, bypassrls: true },
  lifecycle_worker: { login: false, bypassrls: true },
  eraser: { login: false, bypassrls: true },
  audit_maintenance: { login: false, bypassrls: true },
};

const EXPECTED_CURRENCIES = {
  AED: 2, AUD: 2, CAD: 2, EUR: 2, GBP: 2, INR: 2, JPY: 0, LKR: 2, SGD: 2, USD: 2,
};
const EXPECTED_METADATA_KEYS = [
  'count', 'method', 'privacy_notice_version', 'rate_limit_scope', 'reason_code', 'result_code', 'scope',
];

const EXPECTED_MIGRATIONS = [
  '20261228000001_core_tables',
  '20261228000002_reference_data',
  '20261228000003_triggers',
  '20261228000004_roles_rls',
  '20261228000005_rate_fetch_policy',
];

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}
function sameSet(actual, expected) {
  return actual.length === expected.length && [...actual].sort().join('|') === [...expected].sort().join('|');
}

const client = new pg.Client({ connectionString: url });
await client.connect();
const q = async (sql, params) => (await client.query(sql, params)).rows;

try {
  const version = (await q(`SELECT current_setting('server_version_num')::int AS n, current_setting('server_version') AS v`))[0];
  check(version.n >= 160000 && version.n < 170000, `expected PostgreSQL 16, found ${version.v}`);
  console.log(`PostgreSQL ${version.v}`);

  // Tables and RLS.
  const tables = (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).map((r) => r.tablename);
  const canonicalPresent = tables.filter((t) => t !== '_prisma_migrations');
  check(sameSet(canonicalPresent, CANONICAL_TABLES), `unexpected table set: ${canonicalPresent.join(', ')}`);

  const rls = await q(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'`);
  const rlsForced = rls.filter((r) => r.relrowsecurity && r.relforcerowsecurity).map((r) => r.relname);
  check(sameSet(rlsForced, RLS_TABLES), `RLS enabled+forced mismatch: ${rlsForced.join(', ')}`);
  for (const t of NO_RLS_TABLES) {
    const row = rls.find((r) => r.relname === t);
    check(row && !row.relrowsecurity && !row.relforcerowsecurity, `${t} must not have RLS`);
  }

  const policyRows = await q(`SELECT tablename, policyname, permissive, roles::text AS roles, cmd, qual, with_check
    FROM pg_policies WHERE schemaname = 'public'`);
  const policies = policyRows.map((r) => `${r.tablename}.${r.policyname}`).sort();
  check(policies.length === 22, `expected 22 policies, found ${policies.length}`);
  check(policies.includes('users.users_self') && policies.includes('audit_events.audit_insert_only'), 'core policies missing');
  check(policies.includes('exchange_rates.rate_read') && policies.includes('exchange_rates.rate_delete_manual'), 'exchange-rate policies missing');
  check(policies.includes('exchange_rates.rate_insert_fetched'), 'exchange_rates.rate_insert_fetched policy missing');
  const rateInsert = policyRows.find((r) => r.tablename === 'exchange_rates' && r.policyname === 'rate_insert_fetched');
  check(rateInsert && rateInsert.permissive === 'PERMISSIVE' && rateInsert.roles === '{lifecycle_worker}'
    && rateInsert.cmd === 'INSERT' && rateInsert.qual === null
    && /user_id IS NULL/.test(rateInsert.with_check ?? '')
    && /source <> 'MANUAL'/.test(rateInsert.with_check ?? ''),
    'exchange_rates.rate_insert_fetched policy shape mismatch');
  for (const t of ['accounts', 'categories', 'tags', 'ledger_accounts', 'transactions', 'transaction_drafts', 'postings',
    'transaction_tags', 'budgets', 'idempotency_keys', 'recovery_codes', 'trusted_devices', 'sessions',
    'device_reset_requests', 'corrections']) {
    check(policies.includes(`${t}.tenant_isolation`), `${t}.tenant_isolation policy missing`);
  }

  // Triggers, trigger functions and the erasure/seeding functions.
  const triggers = (await q(`
    SELECT t.tgname FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT t.tgisinternal`)).map((r) => r.tgname);
  check(sameSet(triggers, TRIGGERS), `trigger mismatch: ${triggers.sort().join(', ')}`);

  const functions = (await q(`
    SELECT p.proname FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`)).map((r) => r.proname);
  check(sameSet(functions, FUNCTIONS), `function mismatch: ${functions.sort().join(', ')}`);
  const erasureSecdef = (await q(`SELECT prosecdef FROM pg_proc WHERE proname = 'erase_user_data'`))[0];
  const seedSecdef = (await q(`SELECT prosecdef FROM pg_proc WHERE proname = 'seed_builtin_categories'`))[0];
  check(erasureSecdef && erasureSecdef.prosecdef === false, 'erase_user_data must be SECURITY INVOKER');
  check(seedSecdef && seedSecdef.prosecdef === true, 'seed_builtin_categories must be SECURITY DEFINER');

  // Roles (cluster-wide, created by the roles/RLS migration).
  const roleRows = await q(`SELECT rolname, rolsuper, rolcanlogin, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication
    FROM pg_roles WHERE rolname = ANY($1)`, [Object.keys(ROLES)]);
  for (const [name, expected] of Object.entries(ROLES)) {
    const row = roleRows.find((r) => r.rolname === name);
    check(Boolean(row), `role ${name} missing`);
    if (!row) continue;
    check(row.rolcanlogin === expected.login, `${name} rolcanlogin=${row.rolcanlogin}`);
    check(row.rolbypassrls === expected.bypassrls, `${name} rolbypassrls=${row.rolbypassrls}`);
    check(!row.rolsuper && !row.rolcreatedb && !row.rolcreaterole && !row.rolreplication, `${name} has elevated attributes`);
  }

  // Reference data.
  const currencies = (await q(`SELECT code, decimal_places FROM currencies ORDER BY code`))
    .map((r) => [r.code.trim(), Number(r.decimal_places)]);
  check(JSON.stringify(currencies) === JSON.stringify(Object.entries(EXPECTED_CURRENCIES)), `currencies mismatch: ${JSON.stringify(currencies)}`);
  const eventTypeCount = Number((await q(`SELECT count(*) AS n FROM audit_event_types`))[0].n);
  check(eventTypeCount === 50, `expected 50 audit_event_types, found ${eventTypeCount}`);
  const metadataKeys = (await q(`SELECT key FROM audit_metadata_keys ORDER BY key`)).map((r) => r.key);
  check(JSON.stringify(metadataKeys) === JSON.stringify(EXPECTED_METADATA_KEYS), `audit_metadata_keys mismatch: ${metadataKeys.join(', ')}`);

  // Grants: least privilege for every runtime role.
  const priv = async (fn, args) => (await q(`SELECT ${fn} AS ok`, args))[0].ok;
  const tablePriv = (role, table, privilege) => priv('has_table_privilege($1, $2, $3)', [role, table, privilege]);
  const columnPriv = (role, table, column, privilege) => priv('has_column_privilege($1, $2, $3, $4)', [role, table, column, privilege]);
  const funcPriv = (role, sig) => priv('has_function_privilege($1, $2, \'EXECUTE\')', [role, sig]);

  check(await tablePriv('app_user', 'accounts', 'SELECT'), 'app_user must read accounts');
  check(await columnPriv('app_user', 'users', 'id', 'SELECT'), 'app_user must read users.id');
  check(!(await columnPriv('app_user', 'users', 'password_hash', 'SELECT')), 'app_user can read password_hash');
  check(await columnPriv('app_user', 'users', 'preferences', 'UPDATE'), 'app_user must update preferences');
  check(!(await columnPriv('app_user', 'users', 'password_hash', 'UPDATE')), 'app_user can update password_hash');
  check(!(await columnPriv('app_user', 'users', 'deletion_requested_at', 'UPDATE')), 'app_user can update deletion fields');
  check(!(await funcPriv('app_user', 'erase_user_data(uuid)')), 'app_user can execute erase_user_data');
  check(!(await funcPriv('app_user', 'seed_builtin_categories(uuid)')), 'app_user can execute seed_builtin_categories');
  check(await funcPriv('app_auth', 'seed_builtin_categories(uuid)'), 'app_auth must execute seed_builtin_categories');
  check(!(await funcPriv('app_auth', 'erase_user_data(uuid)')), 'app_auth can execute erase_user_data');
  for (const table of ['accounts', 'categories', 'tags', 'ledger_accounts', 'transactions', 'transaction_drafts',
    'postings', 'transaction_tags', 'budgets', 'exchange_rates', 'idempotency_keys', 'corrections']) {
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      check(!(await tablePriv('app_auth', table, privilege)), `app_auth has ${privilege} on ${table}`);
    }
  }
  check(await tablePriv('app_auth', 'privacy_requests', 'INSERT'), 'app_auth must insert privacy_requests');
  check(!(await tablePriv('app_auth', 'privacy_requests', 'SELECT')), 'app_auth can read privacy_requests');
  check(await tablePriv('lifecycle_worker', 'privacy_requests', 'SELECT'), 'lifecycle_worker must read privacy_requests');
  check(await tablePriv('lifecycle_worker', 'privacy_requests', 'DELETE'), 'lifecycle_worker must delete expired privacy_requests');
  check(await columnPriv('lifecycle_worker', 'users', 'deletion_requested_at', 'UPDATE'), 'lifecycle_worker must lock users');
  check(!(await columnPriv('lifecycle_worker', 'users', 'password_hash', 'UPDATE')), 'lifecycle_worker can update password_hash');
  check(!(await tablePriv('lifecycle_worker', 'accounts', 'SELECT')), 'lifecycle_worker can read accounts');
  check(await funcPriv('eraser', 'erase_user_data(uuid)'), 'eraser must execute erase_user_data');
  check(!(await funcPriv('eraser', 'seed_builtin_categories(uuid)')), 'eraser can execute seed_builtin_categories');
  check(!(await tablePriv('eraser', 'privacy_requests', 'SELECT')), 'eraser can read privacy_requests');
  check(await columnPriv('eraser', 'audit_events', 'actor_id', 'UPDATE'), 'eraser must scrub audit actor_id');
  check(!(await columnPriv('eraser', 'audit_events', 'action', 'UPDATE')), 'eraser can change audit action');
  check(await tablePriv('audit_maintenance', 'audit_events', 'SELECT'), 'audit_maintenance must read audit_events');
  check(await tablePriv('audit_maintenance', 'audit_events', 'DELETE'), 'audit_maintenance must delete old audit_events');
  check(!(await tablePriv('audit_maintenance', 'users', 'SELECT')), 'audit_maintenance can read users');

  // Prisma migration ledger: all migrations applied and finished, and no runtime role can read it.
  const ledgerExists = (await q(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok`))[0].ok;
  check(ledgerExists, '_prisma_migrations is missing; apply migrations with `prisma migrate deploy` first');
  if (ledgerExists) {
    const applied = await q(`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name`);
    check(applied.length === EXPECTED_MIGRATIONS.length, `expected ${EXPECTED_MIGRATIONS.length} applied migrations, found ${applied.length}`);
    check(sameSet(applied.map((r) => r.migration_name), EXPECTED_MIGRATIONS), 'applied migration names mismatch');
    for (const row of applied) {
      check(row.finished_at !== null && row.rolled_back_at === null, `migration ${row.migration_name} did not finish cleanly`);
    }
    for (const role of Object.keys(ROLES)) {
      check(!(await tablePriv(role, '_prisma_migrations', 'SELECT')), `${role} can read _prisma_migrations`);
      check(!(await tablePriv(role, '_prisma_migrations', 'INSERT')), `${role} can write _prisma_migrations`);
    }
    const publicGrant = (await q(`SELECT count(*)::int AS n FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.oid = 'public._prisma_migrations'::regclass AND a.grantee = 0`))[0].n;
    check(publicGrant === 0, 'PUBLIC has privileges on _prisma_migrations');
  }
} finally {
  await client.end();
}

if (failures.length > 0) {
  console.error(`\nSCHEMA VERIFY FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('SCHEMA VERIFY OK: 27 tables, 24 with forced RLS, 22 policies, 17 triggers, 20 functions, 5 roles, 10 currencies, 50 audit event types, 7 metadata keys, 5 applied migrations');
