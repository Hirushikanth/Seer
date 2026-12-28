// Verify the runtime login roles provisioned by db/scripts/provision-login-roles.mjs.
//
// Checks, from the catalog and (when the password env vars are set) with real connections:
//   - each seer_* login role has LOGIN, NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE,
//     NOREPLICATION, NOBYPASSRLS;
//   - each is a member of exactly ONE role, its designated NOLOGIN role, with SET and not INHERIT;
//   - the five NOLOGIN roles have the attributes defined by the schema migrations;
//   - with SEER_VERIFY_LOGIN_CONNECTIONS=1 and the password env vars: each login can SET ROLE to
//     its own role, cannot SET ROLE to the other four, and has no table privileges before SET ROLE.
//
// Usage: DATABASE_URL=<owner-url> node db/scripts/verify-login-roles.mjs
import pg from 'pg';

const LOGIN_ROLES = [
  { login: 'seer_app_user', group: 'app_user', env: 'SEER_APP_USER_PASSWORD' },
  { login: 'seer_app_auth', group: 'app_auth', env: 'SEER_APP_AUTH_PASSWORD' },
  { login: 'seer_lifecycle_worker', group: 'lifecycle_worker', env: 'SEER_LIFECYCLE_WORKER_PASSWORD' },
  { login: 'seer_eraser', group: 'eraser', env: 'SEER_ERASER_PASSWORD' },
  { login: 'seer_audit_maintenance', group: 'audit_maintenance', env: 'SEER_AUDIT_MAINTENANCE_PASSWORD' },
];

const GROUPS = {
  app_user: { bypassrls: false },
  app_auth: { bypassrls: true },
  lifecycle_worker: { bypassrls: true },
  eraser: { bypassrls: true },
  audit_maintenance: { bypassrls: true },
};

// Fixed role whitelist: SET ROLE cannot take a bound parameter, so only literal statements are used.
// (Never build SET ROLE by interpolating or concatenating a role name.)
const SET_ROLE_SQL = {
  app_user: 'SET ROLE app_user',
  app_auth: 'SET ROLE app_auth',
  lifecycle_worker: 'SET ROLE lifecycle_worker',
  eraser: 'SET ROLE eraser',
  audit_maintenance: 'SET ROLE audit_maintenance',
};

const adminUrl = process.env.OWNER_DATABASE_URL || process.env.DATABASE_URL;
if (!adminUrl) {
  console.error('DATABASE_URL (or OWNER_DATABASE_URL) is required: connection string for the migration/owner credential.');
  process.exit(2);
}
const checkConnections = process.env.SEER_VERIFY_LOGIN_CONNECTIONS === '1';

const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };

const client = new pg.Client({ connectionString: adminUrl });
await client.connect();
try {
  const me = (await client.query('SELECT current_user AS u')).rows[0].u;
  check(!LOGIN_ROLES.some((r) => r.login === me), `verification must run as the owner credential, not ${me}`);
  console.log(`Connected as owner role: ${me}`);

  for (const { login, group } of LOGIN_ROLES) {
    const role = (await client.query(`
      SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit
      FROM pg_roles WHERE rolname = $1`, [login])).rows[0];
    if (!role) { failures.push(`login role ${login} is missing`); continue; }
    check(role.rolcanlogin === true, `${login} cannot log in`);
    check(role.rolsuper === false, `${login} is a superuser`);
    check(role.rolcreatedb === false, `${login} has CREATEDB`);
    check(role.rolcreaterole === false, `${login} has CREATEROLE`);
    check(role.rolreplication === false, `${login} has REPLICATION`);
    check(role.rolbypassrls === false, `${login} has BYPASSRLS`);
    check(role.rolinherit === false, `${login} has INHERIT (expected NOINHERIT)`);

    const memberships = (await client.query(`
      SELECT r.rolname, am.admin_option, am.inherit_option, am.set_option
      FROM pg_auth_members am
      JOIN pg_roles r ON r.oid = am.roleid
      JOIN pg_roles mem ON mem.oid = am.member
      WHERE mem.rolname = $1 ORDER BY r.rolname`, [login])).rows;
    check(memberships.length === 1, `${login} is a member of ${memberships.length} roles (${memberships.map((m) => m.rolname).join(', ')}), expected exactly 1`);
    const membership = memberships.find((m) => m.rolname === group);
    check(Boolean(membership), `${login} is not a member of ${group}`);
    if (membership) {
      check(membership.set_option === true, `${login} lacks SET option on ${group}`);
      check(membership.inherit_option === false, `${login} inherits ${group} (expected INHERIT FALSE)`);
      check(membership.admin_option === false, `${login} has ADMIN on ${group}`);
    }
    for (const other of Object.keys(GROUPS).filter((g) => g !== group)) {
      const has = await client.query('SELECT pg_has_role($1, $2, $3) AS ok', [login, other, 'MEMBER']);
      check(has.rows[0].ok === false, `${login} is a member of ${other}`);
      const canSet = await client.query('SELECT pg_has_role($1, $2, $3) AS ok', [login, other, 'SET']);
      check(canSet.rows[0].ok === false, `${login} can assume role ${other}`);
    }
    const ownSet = await client.query('SELECT pg_has_role($1, $2, $3) AS ok', [login, group, 'SET']);
    check(ownSet.rows[0].ok === true, `${login} cannot assume role ${group}`);
    const ownUsage = await client.query('SELECT pg_has_role($1, $2, $3) AS ok', [login, group, 'USAGE']);
    check(ownUsage.rows[0].ok === false, `${login} has inherited USAGE of ${group} before SET ROLE`);
  }

  for (const [group, expected] of Object.entries(GROUPS)) {
    const role = (await client.query(`
      SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, [group])).rows[0];
    if (!role) { failures.push(`NOLOGIN role ${group} is missing`); continue; }
    check(role.rolcanlogin === false, `${group} must remain NOLOGIN`);
    check(role.rolsuper === false, `${group} must not be a superuser`);
    check(role.rolbypassrls === expected.bypassrls, `${group} rolbypassrls=${role.rolbypassrls}, expected ${expected.bypassrls}`);
  }

  // Real connection checks (passwords come from the environment; nothing is printed).
  if (checkConnections) {
    const base = new URL(adminUrl);
    for (const { login, group, env } of LOGIN_ROLES) {
      const password = process.env[env];
      if (!password) { failures.push(`${env} is required when SEER_VERIFY_LOGIN_CONNECTIONS=1`); continue; }
      const url = new URL(base.toString());
      url.username = login;
      url.password = password;
      const c = new pg.Client({ connectionString: url.toString() });
      await c.connect();
      try {
        const who = (await c.query('SELECT current_user AS u, session_user AS s')).rows[0];
        check(who.s === login && who.u === login, `${login} session reports current_user=${who.u} session_user=${who.s}`);

        // Before SET ROLE the login has no inherited privileges: even reference tables are denied.
        let deniedBeforeSetRole = false;
        try { await c.query('SELECT count(*) FROM currencies'); } catch { deniedBeforeSetRole = true; }
        check(deniedBeforeSetRole, `${login} could read currencies before SET ROLE`);

        await c.query(SET_ROLE_SQL[group]);
        const current = (await c.query('SELECT current_user AS u')).rows[0].u;
        check(current === group, `${login} assumed ${group} but current_user=${current}`);
        await c.query('RESET ROLE');

        for (const other of Object.keys(GROUPS).filter((g) => g !== group)) {
          let denied = false;
          try { await c.query(SET_ROLE_SQL[other]); } catch { denied = true; }
          check(denied, `${login} could assume role ${other}`);
          try { await c.query('RESET ROLE'); } catch { /* not switched in the denied case */ }
        }
      } finally {
        await c.end();
      }
    }
    console.log(`Connection checks passed for ${LOGIN_ROLES.length} login roles (own SET ROLE allowed, other four denied, no pre-SET privileges).`);
  } else {
    console.log('Catalog checks only; set SEER_VERIFY_LOGIN_CONNECTIONS=1 with password env vars to test real logins.');
  }
} finally {
  await client.end();
}

if (failures.length > 0) {
  console.error(`\nLOGIN ROLE VERIFY FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('LOGIN ROLE VERIFY OK: 5 login roles, each member of exactly one NOLOGIN role, no elevated attributes');
