// M6 device-reset and profile-deletion rate limits (docs/planning/07-API-Contract.md section 6):
// - Device-reset request or completion: 5 per device and 20 per address per hour, 1-hour block.
// - Deletion request: 3 per user per hour.
// Following the M4/M5 module-local convention (export.config.ts, privacy.config.ts), the limits
// default to the contract values and can be lowered through environment variables so integration
// tests can exercise the 429/block behaviour. Env names are documented in the lane report rather
// than .env.example, which another M6 lane owns.

export const DEFAULT_DEVICE_RESET_DEVICE_LIMIT = 5;
export const DEFAULT_DEVICE_RESET_ADDRESS_LIMIT = 20;
export const DEFAULT_DELETION_USER_LIMIT = 3;

export const AUTH_LIMIT_ENV = {
  DEVICE_RESET_DEVICE_LIMIT: 'DEVICE_RESET_DEVICE_LIMIT_PER_HOUR',
  DEVICE_RESET_ADDRESS_LIMIT: 'DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR',
  DELETION_USER_LIMIT: 'PROFILE_DELETION_USER_LIMIT_PER_HOUR',
} as const;

export interface DeviceResetLimitConfig {
  readonly deviceLimit: number;
  readonly addressLimit: number;
}

export interface DeletionLimitConfig {
  readonly userLimit: number;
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

export function loadDeviceResetLimitConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DeviceResetLimitConfig {
  return {
    deviceLimit: readPositiveInt(
      env,
      AUTH_LIMIT_ENV.DEVICE_RESET_DEVICE_LIMIT,
      DEFAULT_DEVICE_RESET_DEVICE_LIMIT,
    ),
    addressLimit: readPositiveInt(
      env,
      AUTH_LIMIT_ENV.DEVICE_RESET_ADDRESS_LIMIT,
      DEFAULT_DEVICE_RESET_ADDRESS_LIMIT,
    ),
  };
}

export function loadDeletionLimitConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DeletionLimitConfig {
  return {
    userLimit: readPositiveInt(
      env,
      AUTH_LIMIT_ENV.DELETION_USER_LIMIT,
      DEFAULT_DELETION_USER_LIMIT,
    ),
  };
}
