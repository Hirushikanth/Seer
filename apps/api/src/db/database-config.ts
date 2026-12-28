// Typed database configuration for the five runtime login roles. Each login role can assume only
// its own NOLOGIN role (db/scripts/provision-login-roles.mjs); its connection URL is read from
// the environment variable listed here (see .env.example).
//
// Note: apps/api/src/config does not yet expose these five URLs or pool options; this module is
// the typed loader for the database layer and is consumed by the DI wiring lane.
export const RUNTIME_ROLES = [
  'app_auth',
  'app_user',
  'lifecycle_worker',
  'eraser',
  'audit_maintenance',
] as const;

export type RuntimeRole = (typeof RUNTIME_ROLES)[number];

export const ROLE_DATABASE_URL_ENV: Readonly<Record<RuntimeRole, string>> = {
  app_auth: 'APP_AUTH_DATABASE_URL',
  app_user: 'APP_USER_DATABASE_URL',
  lifecycle_worker: 'LIFECYCLE_WORKER_DATABASE_URL',
  eraser: 'ERASER_DATABASE_URL',
  audit_maintenance: 'AUDIT_MAINTENANCE_DATABASE_URL',
};

export interface DatabaseConfig {
  readonly roleUrls: Readonly<Record<RuntimeRole, string>>;
  readonly maxPoolSize?: number | undefined;
  readonly connectionTimeoutMs?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
}

export class DatabaseConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid database configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'DatabaseConfigError';
    this.issues = issues;
  }
}

export function isRuntimeRole(value: string): value is RuntimeRole {
  return (RUNTIME_ROLES as readonly string[]).includes(value);
}

export function assertRuntimeRole(value: string): RuntimeRole {
  if (!isRuntimeRole(value)) {
    throw new Error(`Unsupported runtime database role: ${value}`);
  }
  return value;
}

// Validates the URL shape without ever echoing the URL (it contains a password).
function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return false;
    return url.hostname.length > 0;
  } catch {
    return false;
  }
}

// Builds a validated config from explicit role URLs. Used by the environment loader and by
// integration tests, which receive the harness URLs directly (SEER_TEST_DB_*_URL).
export function buildDatabaseConfig(
  roleUrls: Readonly<Record<RuntimeRole, string>>,
  options: Omit<DatabaseConfig, 'roleUrls'> = {},
): DatabaseConfig {
  const issues: string[] = [];
  for (const role of RUNTIME_ROLES) {
    if (!isPostgresUrl(roleUrls[role])) {
      issues.push(`${role} database URL must be a postgres:// or postgresql:// URL`);
    }
  }
  if (issues.length > 0) throw new DatabaseConfigError(issues);
  return {
    roleUrls: { ...roleUrls },
    maxPoolSize: options.maxPoolSize,
    connectionTimeoutMs: options.connectionTimeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
  };
}

// Loads and validates all five runtime role URLs from an environment object.
export function loadDatabaseConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DatabaseConfig {
  const issues: string[] = [];
  const urls = {} as Record<RuntimeRole, string>;
  for (const role of RUNTIME_ROLES) {
    const envName = ROLE_DATABASE_URL_ENV[role];
    const value = env[envName];
    if (value === undefined || value.trim() === '') {
      issues.push(`${envName} is required (runtime connection URL for role ${role})`);
      continue;
    }
    if (!isPostgresUrl(value)) {
      issues.push(`${envName} must be a postgres:// or postgresql:// URL`);
      continue;
    }
    urls[role] = value;
  }
  if (issues.length > 0) throw new DatabaseConfigError(issues);
  return { roleUrls: urls };
}
