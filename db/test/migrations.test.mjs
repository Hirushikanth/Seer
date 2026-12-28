// Static invariants for the migration chain and role provisioning mapping.
// These run without a database; PostgreSQL 16 behaviour is verified by the CI database jobs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dbDir = resolve(here, '..');
const repoRoot = resolve(dbDir, '..');
const migrationsDir = join(dbDir, 'prisma', 'migrations');

const EXPECTED_MIGRATIONS = [
  '20261228000001_core_tables',
  '20261228000002_reference_data',
  '20261228000003_triggers',
  '20261228000004_roles_rls',
  '20261228000005_rate_fetch_policy',
];

const ROLE_MAPPING = [
  ['seer_app_user', 'app_user'],
  ['seer_app_auth', 'app_auth'],
  ['seer_lifecycle_worker', 'lifecycle_worker'],
  ['seer_eraser', 'eraser'],
  ['seer_audit_maintenance', 'audit_maintenance'],
];

test('migration directories are the expected ordered, versioned set', () => {
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  assert.deepEqual(dirs, EXPECTED_MIGRATIONS);
  for (const dir of dirs) {
    assert.match(dir, /^\d{14}_[a-z0-9_]+$/);
    const sql = readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8');
    assert.ok(sql.trim().length > 0, `${dir} migration.sql is not empty`);
  }
  const lock = readFileSync(join(migrationsDir, 'migration_lock.toml'), 'utf8');
  assert.match(lock, /^provider = "postgresql"$/m);
});

test('the five NOLOGIN roles in the canonical schema match the provisioned login mapping', () => {
  const canonical = readFileSync(join(repoRoot, 'schema', 'seer-v0.2.sql'), 'utf8');
  const canonicalRoles = [...canonical.matchAll(/^CREATE ROLE (\w+) NOLOGIN( BYPASSRLS)?;$/gm)]
    .map((m) => m[1])
    .sort();
  // The five roles are cluster-wide contract names; login credentials are a separate layer.
  const provisioner = readFileSync(join(dbDir, 'scripts', 'provision-login-roles.mjs'), 'utf8');
  const mappedGroups = ROLE_MAPPING.map(([login, group]) => {
    assert.ok(provisioner.includes(`login: '${login}'`), `provisioner is missing ${login}`);
    assert.ok(provisioner.includes(`group: '${group}'`), `provisioner is missing ${group}`);
    return group;
  });
  assert.deepEqual([...mappedGroups].sort(), canonicalRoles);
  assert.deepEqual(canonicalRoles, ['app_auth', 'app_user', 'audit_maintenance', 'eraser', 'lifecycle_worker']);
  const logins = ROLE_MAPPING.map(([login]) => login);
  assert.equal(new Set(logins).size, 5);
  assert.ok(existsSync(join(dbDir, 'scripts', 'verify-login-roles.mjs')));
});
