import { HOUR_MS, retryAfterSeconds } from '../../src/common/clock.js';
import {
  RATE_LIMIT_RULES,
  RateLimitCounter,
  RecoveryAttempts,
  SIGN_IN_RESET_MS,
  SignInBuckets,
  baseSignInDelaySeconds,
  computeSignInDelayMs,
  deriveSignInJitterUnit,
  rateLimitAddressHash,
  rateLimitScopeKeyHash,
  rateLimitUsernameHash,
} from '../../src/ratelimit/index.js';
import { createIntegrationPools, uniqueSuffix } from './helpers.js';
import type { DatabasePools } from '../../src/db/index.js';

const HMAC_KEY = 'integration-test-rate-limit-hmac-key-32-bytes-plus';
const T0 = Date.UTC(2026, 0, 1, 10, 0, 0);

describe('auth rate-limit counters, sign-in buckets and recovery attempts (PostgreSQL 16)', () => {
  let pools: DatabasePools;

  beforeAll(() => {
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await pools.end();
  });

  describe('RateLimitCounter', () => {
    it('enforces signup 5/hour + 20/day, blocks for an hour, and never increments blocked requests', async () => {
      let now = T0;
      const counter = new RateLimitCounter(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const subject = `signup-${uniqueSuffix()}`;
      const hourRule = RATE_LIMIT_RULES.SIGNUP_ADDRESS_HOUR;
      const dayRule = RATE_LIMIT_RULES.SIGNUP_ADDRESS_DAY;
      const hourHash = rateLimitScopeKeyHash(HMAC_KEY, hourRule.scope, subject);
      const dayHash = rateLimitScopeKeyHash(HMAC_KEY, dayRule.scope, subject);

      const targets = [
        { rule: hourRule, subject },
        { rule: dayRule, subject },
      ];
      for (let i = 1; i <= 5; i += 1) {
        const decision = await counter.consumeAll(targets);
        expect(decision).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 5 - i });
      }

      const blocked = await counter.consumeAll(targets);
      expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });

      const readRows = () =>
        pools.withAuthTx(async (client) => {
          const hour = await client.query<{ count: number; blocked_until: Date | null }>(
            `SELECT count, blocked_until FROM auth_rate_limits
              WHERE scope = $1 AND key_hash = $2 ORDER BY window_start`,
            [hourRule.scope, hourHash],
          );
          const day = await client.query<{ count: number; blocked_until: Date | null }>(
            `SELECT count, blocked_until FROM auth_rate_limits
              WHERE scope = $1 AND key_hash = $2 ORDER BY window_start`,
            [dayRule.scope, dayHash],
          );
          return { hour: hour.rows, day: day.rows };
        });

      const afterBlock = await readRows();
      expect(afterBlock.hour).toHaveLength(1);
      expect(afterBlock.hour[0]?.count).toBe(5);
      expect(afterBlock.hour[0]?.blocked_until?.getTime()).toBe(now + HOUR_MS);
      expect(afterBlock.day).toHaveLength(1);
      expect(afterBlock.day[0]?.count).toBe(5);

      // During the block no counter increments and Retry-After shrinks with the clock.
      now += 10 * 60 * 1000;
      const during = await counter.consumeAll(targets);
      expect(during).toEqual({ allowed: false, retryAfterSeconds: 3000, remaining: 0 });
      const afterDuring = await readRows();
      expect(afterDuring.hour[0]?.count).toBe(5);
      expect(afterDuring.day[0]?.count).toBe(5);

      // After the 1-hour block, a new hour window starts and the request is allowed again.
      now = T0 + HOUR_MS;
      const afterBlockWindow = await counter.consumeAll(targets);
      expect(afterBlockWindow.allowed).toBe(true);
      expect(afterBlockWindow.remaining).toBe(4);
      const afterNext = await readRows();
      expect(afterNext.hour).toHaveLength(2);
      expect(afterNext.day[0]?.count).toBe(6);
    });

    it('enforces the daily signup limit across hour windows and resets on the next day', async () => {
      const dayRule = RATE_LIMIT_RULES.SIGNUP_ADDRESS_DAY;
      let now = Date.UTC(2026, 0, 1, 9, 0, 0);
      const counter = new RateLimitCounter(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const subject = `signup-day-${uniqueSuffix()}`;
      const keyHash = rateLimitScopeKeyHash(HMAC_KEY, dayRule.scope, subject);

      for (let n = 1; n <= 20; n += 1) {
        const decision = await counter.consume(dayRule, subject);
        expect(decision).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 20 - n });
      }
      const blocked = await counter.consume(dayRule, subject);
      expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
      const again = await counter.consume(dayRule, subject);
      expect(again).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });

      const stored = await pools.withAuthTx(async (client) => {
        const result = await client.query<{ count: number; blocked_until: Date | null }>(
          'SELECT count, blocked_until FROM auth_rate_limits WHERE scope = $1 AND key_hash = $2',
          [dayRule.scope, keyHash],
        );
        return result.rows;
      });
      expect(stored).toHaveLength(1);
      expect(stored[0]?.count).toBe(20);
      expect(stored[0]?.blocked_until?.getTime()).toBe(now + HOUR_MS);

      // Next UTC day: new window, previous block expired, allowed again.
      now = Date.UTC(2026, 0, 2, 0, 0, 1);
      const nextDay = await counter.consume(dayRule, subject);
      expect(nextDay).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 19 });
    });

    it('enforces the privacy contact form 5/hour limit with window-end Retry-After and no block row', async () => {
      let now = T0;
      const counter = new RateLimitCounter(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const rule = RATE_LIMIT_RULES.PRIVACY_CONTACT_ADDRESS_HOUR;
      const subject = `privacy-${uniqueSuffix()}`;
      const keyHash = rateLimitScopeKeyHash(HMAC_KEY, rule.scope, subject);

      for (let n = 1; n <= 5; n += 1) {
        expect((await counter.consume(rule, subject)).allowed).toBe(true);
      }
      const denied = await counter.consume(rule, subject);
      expect(denied).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
      now += 10 * 60 * 1000;
      const stillDenied = await counter.consume(rule, subject);
      expect(stillDenied).toEqual({ allowed: false, retryAfterSeconds: 3000, remaining: 0 });

      const stored = await pools.withAuthTx(async (client) => {
        const result = await client.query<{ count: number; blocked_until: Date | null }>(
          'SELECT count, blocked_until FROM auth_rate_limits WHERE scope = $1 AND key_hash = $2',
          [rule.scope, keyHash],
        );
        return result.rows[0];
      });
      expect(stored?.count).toBe(5);
      expect(stored?.blocked_until).toBeNull();

      now = T0 + HOUR_MS;
      const nextWindow = await counter.consume(rule, subject);
      expect(nextWindow.allowed).toBe(true);
    });
  });

  describe('SignInBuckets', () => {
    async function readBucket(username: string, address: string) {
      const usernameHash = rateLimitUsernameHash(HMAC_KEY, username);
      const addressHash = rateLimitAddressHash(HMAC_KEY, address);
      const rows = await pools.withAuthTx(async (client) => {
        const result = await client.query<{
          failed_logins: number;
          last_failed_at: Date | null;
          next_allowed_at: Date | null;
        }>(
          `SELECT failed_logins, last_failed_at, next_allowed_at
             FROM sign_in_attempt_buckets
            WHERE username_hash = $1 AND address_hash = $2`,
          [usernameHash, addressHash],
        );
        return result.rows;
      });
      return { usernameHash, addressHash, rows };
    }

    it('progresses from the fifth failure with reproducible jitter, ignores attempts during delay and resets on success', async () => {
      let now = Date.UTC(2026, 0, 1, 12, 0, 0);
      const buckets = new SignInBuckets(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const username = `SignIn_${uniqueSuffix()}`;
      const address = `addr-signin-${uniqueSuffix()}`;

      expect(await buckets.checkDelay(username, address)).toEqual({
        delayed: false,
        retryAfterSeconds: 0,
        failedLogins: 0,
      });

      for (let n = 1; n <= 4; n += 1) {
        expect(await buckets.recordFailure(username, address)).toEqual({
          delayed: false,
          retryAfterSeconds: 0,
          failedLogins: n,
          recorded: true,
        });
      }
      const fifth = await buckets.recordFailure(username, address);
      expect(fifth.recorded).toBe(true);
      expect(fifth.delayed).toBe(true);
      expect(fifth.failedLogins).toBe(5);
      expect(fifth.retryAfterSeconds).toBeGreaterThanOrEqual(2);
      expect(fifth.retryAfterSeconds).toBeLessThanOrEqual(3);

      const bucketAfterFifth = await readBucket(username, address);
      expect(bucketAfterFifth.rows).toHaveLength(1);
      const row = bucketAfterFifth.rows[0];
      expect(row?.failed_logins).toBe(5);
      expect(row?.last_failed_at?.getTime()).toBe(now);
      const expectedDelayMs = computeSignInDelayMs(
        5,
        deriveSignInJitterUnit(
          HMAC_KEY,
          bucketAfterFifth.usernameHash,
          bucketAfterFifth.addressHash,
          5,
        ),
      );
      expect(expectedDelayMs).toBeGreaterThanOrEqual(1600);
      expect(expectedDelayMs).toBeLessThanOrEqual(2400);
      expect(row?.next_allowed_at?.getTime()).toBe(now + expectedDelayMs);
      expect(fifth.retryAfterSeconds).toBe(retryAfterSeconds(expectedDelayMs));

      // During the delay: check reports delayed and recordFailure does not increment or extend.
      now += 1000;
      const during = await buckets.recordFailure(username, address);
      expect(during.recorded).toBe(false);
      expect(during.delayed).toBe(true);
      expect(during.failedLogins).toBe(5);
      expect(during.retryAfterSeconds).toBe(retryAfterSeconds(expectedDelayMs - 1000));

      const checkDuring = await buckets.checkDelay(username, address);
      expect(checkDuring).toEqual({
        delayed: true,
        retryAfterSeconds: retryAfterSeconds(expectedDelayMs - 1000),
        failedLogins: 5,
      });
      const bucketDuring = (await readBucket(username, address)).rows[0];
      expect(bucketDuring?.failed_logins).toBe(5);
      expect(bucketDuring?.last_failed_at?.getTime()).toBe(now - 1000);
      expect(bucketDuring?.next_allowed_at?.getTime()).toBe(now - 1000 + expectedDelayMs);

      // Once the delay elapses, the sixth failure increments and gets the 4 s base delay.
      now = (bucketDuring?.next_allowed_at?.getTime() ?? 0);
      const sixth = await buckets.recordFailure(username, address);
      expect(sixth.recorded).toBe(true);
      expect(sixth.failedLogins).toBe(6);
      expect(sixth.delayed).toBe(true);
      const bucketSixth = (await readBucket(username, address)).rows[0];
      const sixthDelayMs = (bucketSixth?.next_allowed_at?.getTime() ?? 0) - now;
      expect(sixthDelayMs).toBeGreaterThanOrEqual(3200);
      expect(sixthDelayMs).toBeLessThanOrEqual(4800);
      expect(sixth.retryAfterSeconds).toBe(retryAfterSeconds(sixthDelayMs));

      // Success deletes the bucket, resetting the count.
      expect(await buckets.recordSuccess(username, address)).toEqual({
        delayed: false,
        retryAfterSeconds: 0,
        failedLogins: 0,
      });
      expect((await readBucket(username, address)).rows).toHaveLength(0);
      expect(await buckets.checkDelay(username, address)).toEqual({
        delayed: false,
        retryAfterSeconds: 0,
        failedLogins: 0,
      });
      const afterSuccess = await buckets.recordFailure(username, address);
      expect(afterSuccess.failedLogins).toBe(1);
      expect(afterSuccess.delayed).toBe(false);
    });

    it('resets the bucket after 30 minutes without a failure', async () => {
      let now = Date.UTC(2026, 0, 1, 12, 0, 0);
      const buckets = new SignInBuckets(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const username = `Reset_${uniqueSuffix()}`;
      const address = `addr-reset-${uniqueSuffix()}`;

      for (let n = 1; n <= 3; n += 1) {
        const result = await buckets.recordFailure(username, address);
        expect(result.failedLogins).toBe(n);
      }
      now += SIGN_IN_RESET_MS;
      expect(await buckets.checkDelay(username, address)).toEqual({
        delayed: false,
        retryAfterSeconds: 0,
        failedLogins: 0,
      });
      expect((await readBucket(username, address)).rows).toHaveLength(0);
      expect((await buckets.recordFailure(username, address)).failedLogins).toBe(1);
    });

    it('caps the base delay at 900 seconds (with ±20% jitter) and shares buckets across username case', async () => {
      let now = Date.UTC(2026, 0, 1, 12, 0, 0);
      const buckets = new SignInBuckets(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const username = `Cap_${uniqueSuffix()}`;
      const address = `addr-cap-${uniqueSuffix()}`;

      for (let n = 1; n <= 14; n += 1) {
        const rowBefore = (await readBucket(username, address)).rows[0];
        if (rowBefore?.next_allowed_at) now = rowBefore.next_allowed_at.getTime();
        const result = await buckets.recordFailure(username, address);
        expect(result.recorded).toBe(true);
        expect(result.failedLogins).toBe(n);
        const row = (await readBucket(username, address)).rows[0];
        const delayMs = (row?.next_allowed_at?.getTime() ?? 0) - (row?.last_failed_at?.getTime() ?? 0);
        const baseSeconds = baseSignInDelaySeconds(n);
        if (n < 5) {
          expect(row?.next_allowed_at).toBeNull();
        } else {
          expect(delayMs).toBeGreaterThanOrEqual(Math.floor(baseSeconds * 1000 * 0.8));
          expect(delayMs).toBeLessThanOrEqual(Math.ceil(baseSeconds * 1000 * 1.2));
          expect(result.retryAfterSeconds).toBe(Math.ceil(delayMs / 1000));
        }
      }
      const finalRow = (await readBucket(username, address)).rows[0];
      const finalDelay = (finalRow?.next_allowed_at?.getTime() ?? 0) - (finalRow?.last_failed_at?.getTime() ?? 0);
      expect(finalDelay).toBeGreaterThanOrEqual(720_000);
      expect(finalDelay).toBeLessThanOrEqual(1_080_000);

      // Usernames are lower-cased and NFC-normalized before hashing: one shared bucket.
      const caseUser = `MixedCase_${uniqueSuffix()}`;
      const caseAddress = `addr-case-${uniqueSuffix()}`;
      expect((await buckets.recordFailure(caseUser, caseAddress)).failedLogins).toBe(1);
      expect((await buckets.recordFailure(caseUser.toLowerCase(), caseAddress)).failedLogins).toBe(2);
      const caseRows = await readBucket(caseUser, caseAddress);
      expect(caseRows.rows).toHaveLength(1);
      expect(caseRows.rows[0]?.failed_logins).toBe(2);
    });
  });

  describe('RecoveryAttempts', () => {
    async function attemptCount(address: string): Promise<number> {
      const addressHash = rateLimitAddressHash(HMAC_KEY, address);
      return pools.withAuthTx(async (client) => {
        const result = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM recovery_code_attempts WHERE address_hash = $1',
          [addressHash],
        );
        return result.rows[0]?.count ?? 0;
      });
    }

    it('blocks the address after 30 failures in a rolling 24h for 1h, records only keyed hashes and never blocks the username (D2)', async () => {
      const startedAt = Date.UTC(2026, 0, 1, 12, 0, 0);
      let now = startedAt;
      const attempts = new RecoveryAttempts(pools, { hmacKey: HMAC_KEY, clock: () => now });
      const username = `Victim_${uniqueSuffix()}`;
      const address = `addr-recovery-${uniqueSuffix()}`;

      expect(await attempts.check(address)).toEqual({ blocked: false, retryAfterSeconds: 0 });

      for (let n = 1; n <= 29; n += 1) {
        const result = await attempts.recordFailure(username, address);
        expect(result).toEqual({ recorded: true, blocked: false, retryAfterSeconds: 0 });
      }
      expect(await attemptCount(address)).toBe(29);
      expect(await attempts.check(address)).toEqual({ blocked: false, retryAfterSeconds: 0 });

      const thirtieth = await attempts.recordFailure(username, address);
      expect(thirtieth).toEqual({ recorded: true, blocked: true, retryAfterSeconds: 3600 });
      expect(await attemptCount(address)).toBe(30);
      expect(await attempts.check(address)).toEqual({ blocked: true, retryAfterSeconds: 3600 });

      // Attempts during the block are rejected without recording another attempt.
      const duringBlock = await attempts.recordFailure(username, address);
      expect(duringBlock).toEqual({ recorded: false, blocked: true, retryAfterSeconds: 3600 });
      expect(await attemptCount(address)).toBe(30);

      // Only keyed 32-byte hashes are stored, never raw username or address.
      const stored = await pools.withAuthTx(async (client) => {
        const result = await client.query<{ username_hash: Buffer; address_hash: Buffer }>(
          'SELECT username_hash, address_hash FROM recovery_code_attempts WHERE address_hash = $1 LIMIT 1',
          [rateLimitAddressHash(HMAC_KEY, address)],
        );
        return result.rows[0];
      });
      expect(stored?.address_hash).toHaveLength(32);
      expect(stored?.username_hash).toHaveLength(32);
      expect(stored?.address_hash.toString('utf8')).not.toContain(address);
      expect(stored?.username_hash.toString('utf8').toLowerCase()).not.toContain(username.toLowerCase());

      // After the 1-hour block expires, the rolling 24h count is still >= 30, so the next
      // recorded failure blocks again for another hour.
      now = startedAt + HOUR_MS + 1;
      expect(await attempts.check(address)).toEqual({ blocked: false, retryAfterSeconds: 0 });
      const afterExpiry = await attempts.recordFailure(username, address);
      expect(afterExpiry).toEqual({ recorded: true, blocked: true, retryAfterSeconds: 3600 });
      expect(await attemptCount(address)).toBe(31);

      // D2: the same username from another address is never blocked by the first address's failures.
      const otherAddress = `addr-recovery-other-${uniqueSuffix()}`;
      expect(await attempts.check(otherAddress)).toEqual({ blocked: false, retryAfterSeconds: 0 });
      const otherResult = await attempts.recordFailure(username, otherAddress);
      expect(otherResult).toEqual({ recorded: true, blocked: false, retryAfterSeconds: 0 });
      expect(await attempts.check(otherAddress)).toEqual({ blocked: false, retryAfterSeconds: 0 });

      // After the rolling 24-hour window passes, failures from the start are excluded.
      now = startedAt + 24 * HOUR_MS + 1;
      expect(await attempts.check(address)).toEqual({ blocked: false, retryAfterSeconds: 0 });
      const afterWindow = await attempts.recordFailure(username, address);
      expect(afterWindow).toEqual({ recorded: true, blocked: false, retryAfterSeconds: 0 });
    });
  });
});
