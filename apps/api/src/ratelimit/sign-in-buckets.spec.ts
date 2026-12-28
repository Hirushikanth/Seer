import type { QueryResult, QueryResultRow } from 'pg';
import type { QueryExecutor } from '../db/database-pools.js';
import { SECOND_MS } from '../common/clock.js';
import {
  SIGN_IN_MAX_DELAY_SECONDS,
  SIGN_IN_RESET_MS,
  SignInBuckets,
  baseSignInDelaySeconds,
  computeSignInDelayMs,
  deriveSignInJitterUnit,
  jitterFactor,
  rateLimitAddressHash,
  rateLimitUsernameHash,
} from './index.js';

const HMAC_KEY = 'unit-test-sign-in-hmac-key-long-enough';

describe('sign-in delay formula', () => {
  it('has no delay before the fifth consecutive failure', () => {
    expect(baseSignInDelaySeconds(0)).toBe(0);
    expect(baseSignInDelaySeconds(1)).toBe(0);
    expect(baseSignInDelaySeconds(4)).toBe(0);
  });

  it('uses min(2^(n-4), 900) seconds after five failures', () => {
    expect(baseSignInDelaySeconds(5)).toBe(2);
    expect(baseSignInDelaySeconds(6)).toBe(4);
    expect(baseSignInDelaySeconds(7)).toBe(8);
    expect(baseSignInDelaySeconds(8)).toBe(16);
    expect(baseSignInDelaySeconds(9)).toBe(32);
    expect(baseSignInDelaySeconds(13)).toBe(512);
    expect(baseSignInDelaySeconds(14)).toBe(SIGN_IN_MAX_DELAY_SECONDS);
    expect(baseSignInDelaySeconds(15)).toBe(900);
    expect(baseSignInDelaySeconds(1000)).toBe(900);
    expect(baseSignInDelaySeconds(-3)).toBe(0);
    expect(baseSignInDelaySeconds(5.5)).toBe(0);
  });

  it('applies ±20% jitter bounds', () => {
    expect(jitterFactor(0)).toBeCloseTo(0.8, 10);
    expect(jitterFactor(0.5)).toBeCloseTo(1.0, 10);
    expect(jitterFactor(1)).toBeCloseTo(1.2, 10);
    expect(jitterFactor(-1)).toBeCloseTo(0.8, 10);
    expect(jitterFactor(2)).toBeCloseTo(1.2, 10);

    expect(computeSignInDelayMs(5, 0)).toBe(1600);
    expect(computeSignInDelayMs(5, 0.5)).toBe(2000);
    expect(computeSignInDelayMs(5, 1)).toBe(2400);
    expect(computeSignInDelayMs(8, 0)).toBe(12800);
    expect(computeSignInDelayMs(8, 1)).toBe(19200);
    expect(computeSignInDelayMs(14, 0)).toBe(720_000);
    expect(computeSignInDelayMs(14, 1)).toBe(1_080_000);
    expect(computeSignInDelayMs(40, 0.5)).toBe(900_000);
    expect(computeSignInDelayMs(4, 1)).toBe(0);

    for (let n = 5; n <= 20; n += 1) {
      for (const unit of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
        const baseMs = baseSignInDelaySeconds(n) * 1000;
        const delay = computeSignInDelayMs(n, unit);
        expect(delay).toBeGreaterThanOrEqual(Math.floor(baseMs * 0.8));
        expect(delay).toBeLessThanOrEqual(Math.ceil(baseMs * 1.2));
      }
    }
  });

  it('derives reproducible jitter from the key, bucket hashes and attempt count', () => {
    const usernameHash = rateLimitUsernameHash(HMAC_KEY, 'Alice');
    const addressHash = rateLimitAddressHash(HMAC_KEY, '203.0.113.5');
    const first = deriveSignInJitterUnit(HMAC_KEY, usernameHash, addressHash, 5);
    const second = deriveSignInJitterUnit(HMAC_KEY, usernameHash, addressHash, 5);
    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(1);
    expect(computeSignInDelayMs(5, first)).toBe(computeSignInDelayMs(5, second));

    const sixth = deriveSignInJitterUnit(HMAC_KEY, usernameHash, addressHash, 6);
    expect(sixth).not.toBe(first);
    const otherBucket = deriveSignInJitterUnit(
      HMAC_KEY,
      usernameHash,
      rateLimitAddressHash(HMAC_KEY, '203.0.113.6'),
      5,
    );
    expect(otherBucket).not.toBe(first);
    const otherKey = deriveSignInJitterUnit(
      'another-key-long-enough-for-tests',
      usernameHash,
      addressHash,
      5,
    );
    expect(otherKey).not.toBe(first);
  });
});

type BucketRow = {
  usernameHash: Buffer;
  addressHash: Buffer;
  failedLogins: number;
  lastFailedAtMs: number | null;
  nextAllowedAtMs: number | null;
};

function resultOf<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, command: '', rowCount: rows.length, oid: 0, fields: [] };
}

function asBuffer(value: unknown): Buffer {
  return Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
}

function asDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  throw new Error('expected Date or null');
}

class FakeSignInStore {
  readonly buckets: BucketRow[] = [];

  private find(usernameHash: Buffer, addressHash: Buffer): BucketRow | undefined {
    return this.buckets.find(
      (bucket) => bucket.usernameHash.equals(usernameHash) && bucket.addressHash.equals(addressHash),
    );
  }

  readonly client: QueryExecutor = {
    query: async <R extends QueryResultRow>(text: string, values: unknown[] = []): Promise<QueryResult<R>> => {
      if (text.includes('INSERT INTO sign_in_attempt_buckets') && text.includes('DO NOTHING')) {
        const usernameHash = asBuffer(values[0]);
        const addressHash = asBuffer(values[1]);
        if (!this.find(usernameHash, addressHash)) {
          this.buckets.push({
            usernameHash,
            addressHash,
            failedLogins: 0,
            lastFailedAtMs: null,
            nextAllowedAtMs: null,
          });
        }
        return resultOf([] as R[]);
      }
      if (text.includes('SELECT failed_logins, last_failed_at, next_allowed_at')) {
        const usernameHash = asBuffer(values[0]);
        const addressHash = asBuffer(values[1]);
        const bucket = this.find(usernameHash, addressHash);
        if (!bucket) return resultOf([] as R[]);
        return resultOf([
          {
            failed_logins: bucket.failedLogins,
            last_failed_at: bucket.lastFailedAtMs === null ? null : new Date(bucket.lastFailedAtMs),
            next_allowed_at: bucket.nextAllowedAtMs === null ? null : new Date(bucket.nextAllowedAtMs),
          },
        ] as unknown as R[]);
      }
      if (text.includes('UPDATE sign_in_attempt_buckets')) {
        const usernameHash = asBuffer(values[0]);
        const addressHash = asBuffer(values[1]);
        const bucket = this.find(usernameHash, addressHash);
        if (!bucket) throw new Error('missing bucket for update');
        bucket.failedLogins = values[2] as number;
        const lastFailed = asDate(values[3]);
        const nextAllowed = asDate(values[4]);
        bucket.lastFailedAtMs = lastFailed === null ? null : lastFailed.getTime();
        bucket.nextAllowedAtMs = nextAllowed === null ? null : nextAllowed.getTime();
        return resultOf([] as R[]);
      }
      if (text.includes('DELETE FROM sign_in_attempt_buckets')) {
        const usernameHash = asBuffer(values[0]);
        const addressHash = asBuffer(values[1]);
        const index = this.buckets.findIndex(
          (bucket) => bucket.usernameHash.equals(usernameHash) && bucket.addressHash.equals(addressHash),
        );
        if (index >= 0) this.buckets.splice(index, 1);
        return resultOf([] as R[]);
      }
      throw new Error(`Unexpected SQL in fake: ${text}`);
    },
  };

  withAuthTx = async <T>(fn: (client: QueryExecutor) => Promise<T>): Promise<T> => fn(this.client);
}

describe('SignInBuckets with a mocked client', () => {
  it('delays progressively from the fifth failure, ignores attempts during the delay and resets after 30 minutes', async () => {
    const store = new FakeSignInStore();
    let now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const buckets = new SignInBuckets(store, { hmacKey: HMAC_KEY, clock: () => now });

    expect(await buckets.checkDelay('Alice', '203.0.113.5')).toEqual({
      delayed: false,
      retryAfterSeconds: 0,
      failedLogins: 0,
    });

    for (let n = 1; n <= 4; n += 1) {
      const result = await buckets.recordFailure('Alice', '203.0.113.5');
      expect(result).toEqual({
        delayed: false,
        retryAfterSeconds: 0,
        failedLogins: n,
        recorded: true,
      });
    }
    expect(store.buckets[0]?.nextAllowedAtMs).toBeNull();

    const fifth = await buckets.recordFailure('Alice', '203.0.113.5');
    expect(fifth.recorded).toBe(true);
    expect(fifth.delayed).toBe(true);
    expect(fifth.failedLogins).toBe(5);
    expect(fifth.retryAfterSeconds).toBeGreaterThanOrEqual(2);
    expect(fifth.retryAfterSeconds).toBeLessThanOrEqual(3);

    // Reproducible jitter: the stored delay matches the HMAC-derived jitter for this bucket + n.
    const usernameHash = rateLimitUsernameHash(HMAC_KEY, 'Alice');
    const addressHash = rateLimitAddressHash(HMAC_KEY, '203.0.113.5');
    const expectedDelay = computeSignInDelayMs(
      5,
      deriveSignInJitterUnit(HMAC_KEY, usernameHash, addressHash, 5),
    );
    expect(expectedDelay).toBeGreaterThanOrEqual(1600);
    expect(expectedDelay).toBeLessThanOrEqual(2400);
    const bucket = store.buckets[0];
    expect(bucket?.nextAllowedAtMs).toBe(now + expectedDelay);
    expect(bucket?.lastFailedAtMs).toBe(now);

    // An attempt during the delay does not increment and does not move the bucket.
    now += SECOND_MS;
    const expectedRetry = Math.ceil((expectedDelay - SECOND_MS) / SECOND_MS);
    const duringDelay = await buckets.recordFailure('Alice', '203.0.113.5');
    expect(duringDelay.recorded).toBe(false);
    expect(duringDelay.delayed).toBe(true);
    expect(duringDelay.failedLogins).toBe(5);
    expect(duringDelay.retryAfterSeconds).toBe(expectedRetry);
    expect(bucket?.failedLogins).toBe(5);
    expect(bucket?.nextAllowedAtMs).toBe(Date.UTC(2026, 0, 1, 12, 0, 0) + expectedDelay);
    expect(bucket?.lastFailedAtMs).toBe(Date.UTC(2026, 0, 1, 12, 0, 0));
    expect(await buckets.checkDelay('Alice', '203.0.113.5')).toEqual({
      delayed: true,
      retryAfterSeconds: expectedRetry,
      failedLogins: 5,
    });

    // After the delay the next failure counts (sixth failure: 4 s base ±20%).
    now = Date.UTC(2026, 0, 1, 12, 0, 0) + expectedDelay;
    const sixth = await buckets.recordFailure('Alice', '203.0.113.5');
    expect(sixth.recorded).toBe(true);
    expect(sixth.failedLogins).toBe(6);
    expect(sixth.delayed).toBe(true);
    const sixthDelay = (bucket?.nextAllowedAtMs ?? 0) - now;
    expect(sixthDelay).toBeGreaterThanOrEqual(3200);
    expect(sixthDelay).toBeLessThanOrEqual(4800);

    // 30 minutes after the last failure the bucket resets.
    now = (bucket?.lastFailedAtMs ?? 0) + SIGN_IN_RESET_MS;
    expect(await buckets.checkDelay('Alice', '203.0.113.5')).toEqual({
      delayed: false,
      retryAfterSeconds: 0,
      failedLogins: 0,
    });
    const afterReset = await buckets.recordFailure('Alice', '203.0.113.5');
    expect(afterReset.failedLogins).toBe(1);
    expect(afterReset.delayed).toBe(false);
  });

  it('shares one bucket across known and unknown usernames and case variants', async () => {
    const store = new FakeSignInStore();
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const buckets = new SignInBuckets(store, { hmacKey: HMAC_KEY, clock: () => now });

    await buckets.recordFailure('Alice', '203.0.113.5');
    const second = await buckets.recordFailure('alice', '203.0.113.5');
    expect(second.failedLogins).toBe(2);
    expect(store.buckets).toHaveLength(1);

    const otherAddress = await buckets.recordFailure('alice', '203.0.113.6');
    expect(otherAddress.failedLogins).toBe(1);
    expect(store.buckets).toHaveLength(2);
  });

  it('resets the bucket on a successful sign-in', async () => {
    const store = new FakeSignInStore();
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const buckets = new SignInBuckets(store, { hmacKey: HMAC_KEY, clock: () => now });

    for (let n = 1; n <= 5; n += 1) {
      await buckets.recordFailure('Alice', '203.0.113.5');
    }
    expect(store.buckets[0]?.failedLogins).toBe(5);
    expect(await buckets.recordSuccess('Alice', '203.0.113.5')).toEqual({
      delayed: false,
      retryAfterSeconds: 0,
      failedLogins: 0,
    });
    expect(store.buckets).toHaveLength(0);
    expect(await buckets.checkDelay('Alice', '203.0.113.5')).toEqual({
      delayed: false,
      retryAfterSeconds: 0,
      failedLogins: 0,
    });
    const next = await buckets.recordFailure('Alice', '203.0.113.5');
    expect(next.failedLogins).toBe(1);
  });

  it('stores only keyed hashes, never the username or address', async () => {
    const store = new FakeSignInStore();
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const buckets = new SignInBuckets(store, { hmacKey: HMAC_KEY, clock: () => now });
    await buckets.recordFailure('Alice', '203.0.113.5');
    const bucket = store.buckets[0];
    expect(bucket?.usernameHash).toHaveLength(32);
    expect(bucket?.addressHash).toHaveLength(32);
    expect(bucket?.usernameHash.toString('utf8')).not.toContain('Alice');
    expect(bucket?.addressHash.toString('utf8')).not.toContain('203.0.113.5');
  });
});
