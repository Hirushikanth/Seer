// Per-user authenticated usage limits (docs/planning/07-API-Contract.md section 6
// "Authenticated reads / writes: 300 reads and 60 financial writes per user per minute; burst
// allowance 10"). The nominal limits and burst allowance are configurable through environment
// variables so integration tests can exercise small values; defaults are the contract values.
//
// Burst interpretation (contract does not define it precisely): a fixed UTC-epoch minute window
// admits `limit + burst` requests per user. The nominal `limit` is the steady budget and the
// extra `burst` requests (default 10) are a one-window burst allowance. A separate sub-second
// bucket would reject legitimate clients that make more than 10 writes in a second while staying
// under the contract's minute budget (for example 60 manual-rate writes), so the burst is folded
// into the same fixed window and stored in the same auth_rate_limits row.

export const DEFAULT_USAGE_READ_LIMIT = 300;
export const DEFAULT_USAGE_WRITE_LIMIT = 60;
export const DEFAULT_USAGE_BURST_ALLOWANCE = 10;

export const USAGE_LIMIT_ENV = {
  READ_LIMIT: 'USAGE_READ_LIMIT_PER_MINUTE',
  WRITE_LIMIT: 'USAGE_WRITE_LIMIT_PER_MINUTE',
  BURST_ALLOWANCE: 'USAGE_BURST_ALLOWANCE',
} as const;

export interface UsageLimitConfig {
  readonly readLimit: number;
  readonly writeLimit: number;
  readonly burstAllowance: number;
}

function readNonNegativeInt(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} must be a non-negative integer (got "${raw}")`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) {
    throw new Error(`${name} must be an integer between 0 and 1000000 (got "${raw}")`);
  }
  return value;
}

export function loadUsageLimitConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): UsageLimitConfig {
  const readLimit = readNonNegativeInt(
    env,
    USAGE_LIMIT_ENV.READ_LIMIT,
    DEFAULT_USAGE_READ_LIMIT,
  );
  const writeLimit = readNonNegativeInt(
    env,
    USAGE_LIMIT_ENV.WRITE_LIMIT,
    DEFAULT_USAGE_WRITE_LIMIT,
  );
  const burstAllowance = readNonNegativeInt(
    env,
    USAGE_LIMIT_ENV.BURST_ALLOWANCE,
    DEFAULT_USAGE_BURST_ALLOWANCE,
  );
  if (readLimit + burstAllowance < 1) {
    throw new Error(`${USAGE_LIMIT_ENV.READ_LIMIT} plus burst must allow at least one request`);
  }
  if (writeLimit + burstAllowance < 1) {
    throw new Error(`${USAGE_LIMIT_ENV.WRITE_LIMIT} plus burst must allow at least one request`);
  }
  return { readLimit, writeLimit, burstAllowance };
}
