// Data-export rate limits (docs/planning/07-API-Contract.md section 6 "Data export:
// 3 per user; 10 per address | Hour"). Following the usage-limits convention, both limits are
// configurable through environment variables so integration tests can exercise small values;
// the defaults are the contract values.

export const DEFAULT_EXPORT_USER_LIMIT = 3;
export const DEFAULT_EXPORT_ADDRESS_LIMIT = 10;

export const EXPORT_LIMIT_ENV = {
  USER_LIMIT: 'PROFILE_EXPORT_USER_LIMIT_PER_HOUR',
  ADDRESS_LIMIT: 'PROFILE_EXPORT_ADDRESS_LIMIT_PER_HOUR',
} as const;

export interface ExportLimitConfig {
  readonly userLimit: number;
  readonly addressLimit: number;
}

function readPositiveInt(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) {
    throw new Error(`${name} must be an integer between 1 and 1000000 (got "${raw}")`);
  }
  return value;
}

export function loadExportLimitConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExportLimitConfig {
  return {
    userLimit: readPositiveInt(env, EXPORT_LIMIT_ENV.USER_LIMIT, DEFAULT_EXPORT_USER_LIMIT),
    addressLimit: readPositiveInt(
      env,
      EXPORT_LIMIT_ENV.ADDRESS_LIMIT,
      DEFAULT_EXPORT_ADDRESS_LIMIT,
    ),
  };
}
