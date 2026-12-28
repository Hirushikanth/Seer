// Privacy contact form rate limit (docs/planning/07-API-Contract.md section 6 "Privacy contact
// form: 5 per address | Hour"). The scope and window live in the shared RATE_LIMIT_RULES table;
// the limit defaults to the contract value and can be lowered for integration tests through
// PRIVACY_CONTACT_LIMIT_PER_HOUR, following the usage-limits convention.

export const DEFAULT_PRIVACY_CONTACT_LIMIT = 5;

export const PRIVACY_LIMIT_ENV = {
  ADDRESS_LIMIT: 'PRIVACY_CONTACT_LIMIT_PER_HOUR',
} as const;

export interface PrivacyLimitConfig {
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

export function loadPrivacyLimitConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PrivacyLimitConfig {
  return {
    addressLimit: readPositiveInt(
      env,
      PRIVACY_LIMIT_ENV.ADDRESS_LIMIT,
      DEFAULT_PRIVACY_CONTACT_LIMIT,
    ),
  };
}
