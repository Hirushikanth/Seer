import type { AuthTxRunner } from '../db/database-pools.js';
import { MINUTE_MS, retryAfterSeconds, systemClock, toDate, type Clock } from '../common/clock.js';
import {
  rateLimitAddressHash,
  rateLimitUsernameHash,
  signInJitterDigest,
} from './keys.js';

// Shared sign-in attempt buckets on sign_in_attempt_buckets, keyed by HMAC of username and network
// address for known AND unknown usernames alike (docs/planning/06-Implementation-Plan.md M1;
// docs/planning/07-API-Contract.md section 6; docs/planning/03-System-Architecture.md section 7.3).
// - After 5 consecutive failures: delay = min(2^(n-4), 900) seconds with ±20% jitter, where n is
//   the consecutive failure count.
// - Reset on success or 30 minutes without failure.
// - Attempts during a delay do not increment the bucket.
// - Jitter reproducibility: the uniform jitter value in [0, 1) is derived as
//   HMAC-SHA-256(RATE_LIMIT_HMAC_KEY, domain || username_hash || address_hash || n) using the
//   first 48 bits, so a given bucket and failure count always produce the same delay without
//   storing randomness or reading the clock.
// All database work runs through app_auth.
export const SIGN_IN_FAILURE_THRESHOLD = 5;
export const SIGN_IN_RESET_MS = 30 * MINUTE_MS;
export const SIGN_IN_MAX_DELAY_SECONDS = 900;
export const SIGN_IN_JITTER_FRACTION = 0.2;

export interface SignInDelayResult {
  readonly delayed: boolean;
  readonly retryAfterSeconds: number;
  readonly failedLogins: number;
}

export interface SignInFailureResult extends SignInDelayResult {
  // false when the attempt arrived during an active delay and therefore did not increment.
  readonly recorded: boolean;
}

export interface SignInBucketsOptions {
  readonly hmacKey: string;
  readonly clock?: Clock | undefined;
}

type BucketRow = {
  failed_logins: number;
  last_failed_at: Date | null;
  next_allowed_at: Date | null;
};

// Base delay in seconds: 0 before the threshold, then 2^(n-4) capped at 900 seconds.
export function baseSignInDelaySeconds(failedLogins: number): number {
  if (!Number.isInteger(failedLogins) || failedLogins < SIGN_IN_FAILURE_THRESHOLD) return 0;
  const exponent = failedLogins - 4;
  // 2^10 = 1024 already exceeds the 900 second cap, so avoid large powers entirely.
  if (exponent >= 10) return SIGN_IN_MAX_DELAY_SECONDS;
  return Math.min(2 ** exponent, SIGN_IN_MAX_DELAY_SECONDS);
}

// Maps a uniform jitter value in [0, 1] to the multiplier [0.8, 1.2] (factor 0.8 at 0 and 1.2 at 1).
export function jitterFactor(jitterUnit: number): number {
  const clamped = Math.min(1, Math.max(0, jitterUnit));
  return 1 + (2 * clamped - 1) * SIGN_IN_JITTER_FRACTION;
}

// Deterministic jittered delay in whole milliseconds for a failure count and jitter unit.
export function computeSignInDelayMs(failedLogins: number, jitterUnit: number): number {
  const baseSeconds = baseSignInDelaySeconds(failedLogins);
  if (baseSeconds === 0) return 0;
  return Math.round(baseSeconds * 1000 * jitterFactor(jitterUnit));
}

// Uniform jitter unit in [0, 1) derived from the keyed digest for this bucket and attempt count.
export function deriveSignInJitterUnit(
  hmacKey: string,
  usernameHash: Buffer,
  addressHash: Buffer,
  failedLogins: number,
): number {
  const digest = signInJitterDigest(hmacKey, usernameHash, addressHash, failedLogins);
  // 48 bits fit exactly in a JavaScript number (< 2^53).
  return digest.readUIntBE(0, 6) / 2 ** 48;
}

export class SignInBuckets {
  private readonly clock: Clock;

  constructor(
    private readonly pools: AuthTxRunner,
    private readonly options: SignInBucketsOptions,
  ) {
    this.clock = options.clock ?? systemClock;
  }

  private bucketHashes(username: string, address: string): { usernameHash: Buffer; addressHash: Buffer } {
    return {
      usernameHash: rateLimitUsernameHash(this.options.hmacKey, username),
      addressHash: rateLimitAddressHash(this.options.hmacKey, address),
    };
  }

  private isExpired(lastFailedAt: Date | null, nowMs: number): boolean {
    return lastFailedAt !== null && nowMs - lastFailedAt.getTime() >= SIGN_IN_RESET_MS;
  }

  // Pre-check before verifying credentials: reports an active delay without changing the bucket.
  async checkDelay(username: string, address: string): Promise<SignInDelayResult> {
    const { usernameHash, addressHash } = this.bucketHashes(username, address);
    const nowMs = this.clock();
    return this.pools.withAuthTx(async (client) => {
      const result = await client.query<BucketRow>(
        `SELECT failed_logins, last_failed_at, next_allowed_at
           FROM sign_in_attempt_buckets
          WHERE username_hash = $1 AND address_hash = $2`,
        [usernameHash, addressHash],
      );
      const row = result.rows[0];
      if (row === undefined) return { delayed: false, retryAfterSeconds: 0, failedLogins: 0 };
      // 30 minutes without failure resets the bucket.
      if (this.isExpired(row.last_failed_at, nowMs)) {
        await client.query(
          'DELETE FROM sign_in_attempt_buckets WHERE username_hash = $1 AND address_hash = $2',
          [usernameHash, addressHash],
        );
        return { delayed: false, retryAfterSeconds: 0, failedLogins: 0 };
      }
      const nextAllowedAt = row.next_allowed_at?.getTime() ?? 0;
      if (nextAllowedAt > nowMs) {
        return {
          delayed: true,
          retryAfterSeconds: retryAfterSeconds(nextAllowedAt - nowMs),
          failedLogins: row.failed_logins,
        };
      }
      return { delayed: false, retryAfterSeconds: 0, failedLogins: row.failed_logins };
    });
  }

  // Records a failed credential check. Attempts during an active delay do not increment.
  async recordFailure(username: string, address: string): Promise<SignInFailureResult> {
    const { usernameHash, addressHash } = this.bucketHashes(username, address);
    const nowMs = this.clock();
    const now = toDate(nowMs);
    return this.pools.withAuthTx(async (client) => {
      await client.query(
        `INSERT INTO sign_in_attempt_buckets
           (username_hash, address_hash, failed_logins, last_failed_at, next_allowed_at)
         VALUES ($1, $2, 0, NULL, NULL)
         ON CONFLICT (username_hash, address_hash) DO NOTHING`,
        [usernameHash, addressHash],
      );
      const result = await client.query<BucketRow>(
        `SELECT failed_logins, last_failed_at, next_allowed_at
           FROM sign_in_attempt_buckets
          WHERE username_hash = $1 AND address_hash = $2
          FOR UPDATE`,
        [usernameHash, addressHash],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error('sign-in bucket row missing after upsert');

      const expired = this.isExpired(row.last_failed_at, nowMs);
      const nextAllowedAtMs = expired ? 0 : (row.next_allowed_at?.getTime() ?? 0);
      // Attempts during a delay do not increment the bucket and do not refresh last_failed_at.
      if (nextAllowedAtMs > nowMs) {
        return {
          delayed: true,
          retryAfterSeconds: retryAfterSeconds(nextAllowedAtMs - nowMs),
          failedLogins: row.failed_logins,
          recorded: false,
        };
      }

      const previousFailures = expired ? 0 : row.failed_logins;
      const failedLogins = previousFailures + 1;
      const jitterUnit = deriveSignInJitterUnit(
        this.options.hmacKey,
        usernameHash,
        addressHash,
        failedLogins,
      );
      const delayMs = computeSignInDelayMs(failedLogins, jitterUnit);
      const nextAllowedAt = delayMs > 0 ? toDate(nowMs + delayMs) : null;

      await client.query(
        `UPDATE sign_in_attempt_buckets
            SET failed_logins = $3, last_failed_at = $4, next_allowed_at = $5
          WHERE username_hash = $1 AND address_hash = $2`,
        [usernameHash, addressHash, failedLogins, now, nextAllowedAt],
      );

      return {
        delayed: delayMs > 0,
        retryAfterSeconds: delayMs > 0 ? retryAfterSeconds(delayMs) : 0,
        failedLogins,
        recorded: true,
      };
    });
  }

  // Successful sign-in resets the bucket (shared semantics for known and unknown usernames).
  async recordSuccess(username: string, address: string): Promise<SignInDelayResult> {
    const { usernameHash, addressHash } = this.bucketHashes(username, address);
    await this.pools.withAuthTx(async (client) => {
      await client.query(
        'DELETE FROM sign_in_attempt_buckets WHERE username_hash = $1 AND address_hash = $2',
        [usernameHash, addressHash],
      );
    });
    return { delayed: false, retryAfterSeconds: 0, failedLogins: 0 };
  }
}
