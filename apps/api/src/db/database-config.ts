// Typed database configuration for the five runtime login roles. Each login role can assume only
// its own NOLOGIN role (db/scripts/provision-login-roles.mjs); its connection URL is read from
// the environment variable listed here (see .env.example).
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

// Architecture section 9.2 defaults: app-user pool max 10, auth pool max 4, worker pool max 2,
// and per-connection web request timeouts (statement 5s, lock 1s, idle-in-transaction 10s).
export const DEFAULT_ROLE_MAX_POOL_SIZES: Readonly<Record<RuntimeRole, number>> = {
  app_auth: 4,
  app_user: 10,
  lifecycle_worker: 2,
  eraser: 2,
  audit_maintenance: 2,
};

export const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;
export const DEFAULT_LOCK_TIMEOUT_MS = 1_000;
export const DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS = 10_000;

export const DATABASE_POOL_ENV = {
  APP_AUTH_MAX_POOL_SIZE: 'DB_POOL_MAX_APP_AUTH',
  APP_USER_MAX_POOL_SIZE: 'DB_POOL_MAX_APP_USER',
  WORKER_MAX_POOL_SIZE: 'DB_POOL_MAX_WORKER',
  STATEMENT_TIMEOUT_MS: 'DB_STATEMENT_TIMEOUT_MS',
  LOCK_TIMEOUT_MS: 'DB_LOCK_TIMEOUT_MS',
  IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS: 'DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS',
} as const;

export interface DatabaseConfig {
  readonly roleUrls: Readonly<Record<RuntimeRole, string>>;
  // Explicit override used by integration test pools; when set it applies to every role.
  readonly maxPoolSize?: number | undefined;
  readonly poolMaxSizes?: Partial<Record<RuntimeRole, number>> | undefined;
  readonly connectionTimeoutMs?: number | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly statementTimeoutMs?: number | undefined;
  readonly lockTimeoutMs?: number | undefined;
  readonly idleInTransactionSessionTimeoutMs?: number | undefined;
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

export function resolveRoleMaxPoolSize(
  config: Omit<DatabaseConfig, 'roleUrls'>,
  role: RuntimeRole,
): number {
  if (config.maxPoolSize !== undefined) return config.maxPoolSize;
  return config.poolMaxSizes?.[role] ?? DEFAULT_ROLE_MAX_POOL_SIZES[role];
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
    poolMaxSizes: options.poolMaxSizes,
    connectionTimeoutMs: options.connectionTimeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
    statementTimeoutMs: options.statementTimeoutMs,
    lockTimeoutMs: options.lockTimeoutMs,
    idleInTransactionSessionTimeoutMs: options.idleInTransactionSessionTimeoutMs,
  };
}

function readBoundedInteger(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
  issues: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    issues.push(`${name} must be an integer between ${String(minimum)} and ${String(maximum)}`);
    return fallback;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    issues.push(`${name} must be an integer between ${String(minimum)} and ${String(maximum)}`);
    return fallback;
  }
  return value;
}

// Loads and validates all five runtime role URLs from an environment object. Pool sizing and
// connection timeouts are optional env overrides with the architecture section 9.2 defaults.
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

  const maxTimeoutMs = 3_600_000;
  const appAuthMax = readBoundedInteger(
    env,
    DATABASE_POOL_ENV.APP_AUTH_MAX_POOL_SIZE,
    DEFAULT_ROLE_MAX_POOL_SIZES.app_auth,
    1,
    1000,
    issues,
  );
  const appUserMax = readBoundedInteger(
    env,
    DATABASE_POOL_ENV.APP_USER_MAX_POOL_SIZE,
    DEFAULT_ROLE_MAX_POOL_SIZES.app_user,
    1,
    1000,
    issues,
  );
  const workerMax = readBoundedInteger(
    env,
    DATABASE_POOL_ENV.WORKER_MAX_POOL_SIZE,
    DEFAULT_ROLE_MAX_POOL_SIZES.lifecycle_worker,
    1,
    1000,
    issues,
  );
  const statementTimeoutMs = readBoundedInteger(
    env,
    DATABASE_POOL_ENV.STATEMENT_TIMEOUT_MS,
    DEFAULT_STATEMENT_TIMEOUT_MS,
    0,
    maxTimeoutMs,
    issues,
  );
  const lockTimeoutMs = readBoundedInteger(
    env,
    DATABASE_POOL_ENV.LOCK_TIMEOUT_MS,
    DEFAULT_LOCK_TIMEOUT_MS,
    0,
    maxTimeoutMs,
    issues,
  );
  const idleInTransactionSessionTimeoutMs = readBoundedInteger(
    env,
    DATABASE_POOL_ENV.IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
    DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
    0,
    maxTimeoutMs,
    issues,
  );

  if (issues.length > 0) throw new DatabaseConfigError(issues);
  return {
    roleUrls: urls,
    poolMaxSizes: {
      app_auth: appAuthMax,
      app_user: appUserMax,
      lifecycle_worker: workerMax,
      eraser: workerMax,
      audit_maintenance: workerMax,
    },
    statementTimeoutMs,
    lockTimeoutMs,
    idleInTransactionSessionTimeoutMs,
  };
}
