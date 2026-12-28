// Provision production login credentials for the five runtime NOLOGIN roles.
//
// Each login role has LOGIN, NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and
// NOBYPASSRLS, and is a member of exactly ONE of the NOLOGIN roles created by the schema
// migrations (WITH INHERIT FALSE, SET TRUE, ADMIN FALSE). The running application must assume its
// single role explicitly (SET LOCAL ROLE ...); no login can assume another runtime role.
//
// Passwords are NEVER stored in this repository. Provide them through the environment:
//   SEER_APP_USER_PASSWORD, SEER_APP_AUTH_PASSWORD, SEER_LIFECYCLE_WORKER_PASSWORD,
//   SEER_ERASER_PASSWORD, SEER_AUDIT_MAINTENANCE_PASSWORD
// (or pass --generate to create random passwords; they are printed once and never written to disk).
//
// Connection: OWNER_DATABASE_URL (falls back to DATABASE_URL), the migration/owner credential -
// never a runtime login role. Re-running rotates passwords and restores the exact membership.
//
// Usage: node db/scripts/provision-login-roles.mjs [--generate]
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const LOGIN_ROLES = [
  { login: 'seer_app_user', group: 'app_user', env: 'SEER_APP_USER_PASSWORD' },
  { login: 'seer_app_auth', group: 'app_auth', env: 'SEER_APP_AUTH_PASSWORD' },
  { login: 'seer_lifecycle_worker', group: 'lifecycle_worker', env: 'SEER_LIFECYCLE_WORKER_PASSWORD' },
  { login: 'seer_eraser', group: 'eraser', env: 'SEER_ERASER_PASSWORD' },
  { login: 'seer_audit_maintenance', group: 'audit_maintenance', env: 'SEER_AUDIT_MAINTENANCE_PASSWORD' },
];

const generate = process.argv.includes('--generate');
const unknownArgs = process.argv.slice(2).filter((a) => a !== '--generate');
if (unknownArgs.length > 0) {
  console.error(`Unknown argument(s): ${unknownArgs.join(' ')}\nUsage: node db/scripts/provision-login-roles.mjs [--generate]`);
  process.exit(2);
}

const adminUrl = process.env.OWNER_DATABASE_URL || process.env.DATABASE_URL;
if (!adminUrl) {
  console.error('DATABASE_URL (or OWNER_DATABASE_URL) is required: connection string for the migration/owner credential.');
  process.exit(2);
}

const missing = LOGIN_ROLES.filter((r) => !process.env[r.env]);
if (missing.length > 0 && !generate) {
  console.error('Missing password environment variable(s):');
  for (const r of missing) console.error(`  - ${r.env} (for ${r.login})`);
  console.error('Set them to strong unique passwords (at least 16 characters), or pass --generate.');
  process.exit(2);
}

const generated = [];
const resolved = LOGIN_ROLES.map((r) => {
  const fromEnv = process.env[r.env];
  if (fromEnv) {
    if (Buffer.byteLength(fromEnv, 'utf8') < 16) {
      console.error(`${r.env} must be at least 16 characters.`);
      process.exit(2);
    }
    if (fromEnv.length > 200 || fromEnv.includes('\0')) {
      console.error(`${r.env} is too long or contains a NUL byte.`);
      process.exit(2);
    }
    return { ...r, password: fromEnv };
  }
  const password = randomBytes(24).toString('base64url');
  generated.push({ login: r.login, env: r.env, password });
  return { ...r, password };
});

const client = new pg.Client({ connectionString: adminUrl });
await client.connect();
try {
  const currentUser = (await client.query('SELECT current_user AS u')).rows[0].u;
  if (LOGIN_ROLES.some((r) => r.login === currentUser) || LOGIN_ROLES.some((r) => r.group === currentUser)) {
    throw new Error(`refusing to provision runtime roles while connected as ${currentUser}; use the separate migration/owner credential`);
  }

  const groupNames = LOGIN_ROLES.map((r) => r.group);
  const groups = (await client.query(
    'SELECT rolname, rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ANY($1)', [groupNames],
  )).rows;
  if (groups.length !== groupNames.length) {
    const present = new Set(groups.map((g) => g.rolname));
    throw new Error(`missing NOLOGIN role(s): ${groupNames.filter((g) => !present.has(g)).join(', ')}; apply the SQL migrations first`);
  }
  for (const g of groups) {
    if (g.rolcanlogin) throw new Error(`${g.rolname} must be NOLOGIN in the schema`);
    if (g.rolsuper) throw new Error(`${g.rolname} must not be a superuser`);
  }

  await client.query('BEGIN');
  for (const { login, group, password } of resolved) {
    // Password is passed to PL/pgSQL through a transaction-local setting and quoted with format(%L);
    // it never appears in SQL text assembled in JavaScript.
    await client.query("SELECT set_config('seer.provision_password', $1, true)", [password]);
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${login}') THEN
          EXECUTE format(
            'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L',
            '${login}', current_setting('seer.provision_password'));
        ELSE
          EXECUTE format(
            'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L',
            '${login}', current_setting('seer.provision_password'));
        END IF;
      END $$`);
    await client.query("SELECT set_config('seer.provision_password', '', true)");

    // Exactly one membership: revoke anything else this login role is a member of.
    await client.query(`
      DO $$
      DECLARE m record;
      BEGIN
        FOR m IN
          SELECT r.rolname AS granted_role
          FROM pg_auth_members am
          JOIN pg_roles r ON r.oid = am.roleid
          JOIN pg_roles mem ON mem.oid = am.member
          WHERE mem.rolname = '${login}' AND r.rolname <> '${group}'
        LOOP
          EXECUTE format('REVOKE %I FROM %I', m.granted_role, '${login}');
        END LOOP;
      END $$`);
    await client.query(`GRANT ${group} TO ${login} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`);
  }
  await client.query('COMMIT');

  console.log('Provisioned runtime login roles (LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS):');
  for (const { login, group } of resolved) {
    console.log(`  ${login} -> member of ${group} only (INHERIT FALSE, SET TRUE, ADMIN FALSE)`);
  }
  if (generated.length > 0) {
    console.log('\nGenerated one-time passwords (store them in the secret manager now; they are not saved anywhere):');
    for (const g of generated) console.log(`  ${g.env}=${g.password}`);
  }
} catch (error) {
  try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
  console.error(`Role provisioning failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
