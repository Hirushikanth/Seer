import type { QueryResult, QueryResultRow } from 'pg';
import type { QueryExecutor } from '../db/database-pools.js';
import { HOUR_MS, MINUTE_MS } from '../common/clock.js';
import {
  RATE_LIMIT_RULES,
  RateLimitCounter,
  rateLimitWindowStart,
  type RateLimitRule,
} from './index.js';

type StoredRow = {
  scope: string;
  keyHash: Buffer;
  windowStartMs: number;
  count: number;
  blockedUntilMs: number | null;
};

function resultOf<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, command: '', rowCount: rows.length, oid: 0, fields: [] };
}

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error('expected bytea parameter');
}

function asDate(value: unknown): Date {
  if (!(value instanceof Date)) throw new Error('expected timestamptz parameter');
  return value;
}

// In-memory implementation of the auth_rate_limits queries used by RateLimitCounter.
class FakeRateLimitStore {
  readonly rows: StoredRow[] = [];

  readonly client: QueryExecutor = {
    query: async <R extends QueryResultRow>(text: string, values: unknown[] = []): Promise<QueryResult<R>> => {
      if (text.includes('ORDER BY blocked_until DESC')) {
        const scope = values[0] as string;
        const keyHash = asBuffer(values[1]);
        const nowMs = asDate(values[2]).getTime();
        const active = this.rows
          .filter(
            (row) =>
              row.scope === scope &&
              row.keyHash.equals(keyHash) &&
              row.blockedUntilMs !== null &&
              row.blockedUntilMs > nowMs,
          )
          .sort((a, b) => (b.blockedUntilMs ?? 0) - (a.blockedUntilMs ?? 0));
        const first = active[0];
        const rows = first ? [{ blocked_until: new Date(first.blockedUntilMs ?? 0) }] : [];
        return resultOf(rows as unknown as R[]);
      }
      if (text.includes('INSERT INTO auth_rate_limits') && text.includes('DO NOTHING')) {
        const scope = values[0] as string;
        const keyHash = asBuffer(values[1]);
        const windowStartMs = asDate(values[2]).getTime();
        const exists = this.rows.some(
          (row) =>
            row.scope === scope &&
            row.keyHash.equals(keyHash) &&
            row.windowStartMs === windowStartMs,
        );
        if (!exists) {
          this.rows.push({ scope, keyHash, windowStartMs, count: 0, blockedUntilMs: null });
        }
        return resultOf([] as R[]);
      }
      if (text.includes('SELECT count, blocked_until FROM auth_rate_limits')) {
        const scope = values[0] as string;
        const keyHash = asBuffer(values[1]);
        const windowStartMs = asDate(values[2]).getTime();
        const row = this.rows.find(
          (candidate) =>
            candidate.scope === scope &&
            candidate.keyHash.equals(keyHash) &&
            candidate.windowStartMs === windowStartMs,
        );
        if (!row) return resultOf([] as R[]);
        return resultOf([
          {
            count: row.count,
            blocked_until: row.blockedUntilMs === null ? null : new Date(row.blockedUntilMs),
          },
        ] as unknown as R[]);
      }
      if (text.includes('UPDATE auth_rate_limits SET blocked_until')) {
        const scope = values[0] as string;
        const keyHash = asBuffer(values[1]);
        const windowStartMs = asDate(values[2]).getTime();
        const blockedUntilMs = asDate(values[3]).getTime();
        const row = this.rows.find(
          (candidate) =>
            candidate.scope === scope &&
            candidate.keyHash.equals(keyHash) &&
            candidate.windowStartMs === windowStartMs,
        );
        if (!row) throw new Error('missing row for block update');
        row.blockedUntilMs = Math.max(row.blockedUntilMs ?? 0, blockedUntilMs);
        return resultOf([] as R[]);
      }
      if (text.includes('UPDATE auth_rate_limits SET count')) {
        const scope = values[0] as string;
        const keyHash = asBuffer(values[1]);
        const windowStartMs = asDate(values[2]).getTime();
        const count = values[3] as number;
        const row = this.rows.find(
          (candidate) =>
            candidate.scope === scope &&
            candidate.keyHash.equals(keyHash) &&
            candidate.windowStartMs === windowStartMs,
        );
        if (!row) throw new Error('missing row for count update');
        row.count = count;
        return resultOf([] as R[]);
      }
      throw new Error(`Unexpected SQL in fake: ${text}`);
    },
  };

  withAuthTx = async <T>(fn: (client: QueryExecutor) => Promise<T>): Promise<T> => fn(this.client);

  rowsForScope(scope: string): StoredRow[] {
    return this.rows.filter((row) => row.scope === scope);
  }
}

const HMAC_KEY = 'unit-test-rate-limit-key-that-is-long-enough';

describe('rate-limit window arithmetic', () => {
  it('anchors windows to the UTC epoch', () => {
    expect(rateLimitWindowStart(0, HOUR_MS)).toBe(0);
    expect(rateLimitWindowStart(HOUR_MS - 1, HOUR_MS)).toBe(0);
    expect(rateLimitWindowStart(HOUR_MS, HOUR_MS)).toBe(HOUR_MS);
    expect(rateLimitWindowStart(Date.UTC(2026, 0, 1, 10, 15, 30), HOUR_MS)).toBe(
      Date.UTC(2026, 0, 1, 10, 0, 0),
    );
    expect(rateLimitWindowStart(Date.UTC(2026, 0, 1, 10, 15, 30), 15 * MINUTE_MS)).toBe(
      Date.UTC(2026, 0, 1, 10, 15, 0),
    );
    expect(rateLimitWindowStart(Date.UTC(2026, 0, 1, 23, 59, 59, 999), 24 * HOUR_MS)).toBe(
      Date.UTC(2026, 0, 1, 0, 0, 0),
    );
  });

  it('rejects non-positive or fractional windows', () => {
    expect(() => rateLimitWindowStart(1000, 0)).toThrow();
    expect(() => rateLimitWindowStart(1000, -1)).toThrow();
    expect(() => rateLimitWindowStart(1000, 1.5)).toThrow();
  });

  it('defines the contract section 6 M1 rules', () => {
    expect(RATE_LIMIT_RULES.SIGNUP_ADDRESS_HOUR).toMatchObject({
      scope: 'signup.address.hour',
      limit: 5,
      windowMs: HOUR_MS,
      blockMs: HOUR_MS,
    });
    expect(RATE_LIMIT_RULES.SIGNUP_ADDRESS_DAY).toMatchObject({
      scope: 'signup.address.day',
      limit: 20,
      windowMs: 24 * HOUR_MS,
      blockMs: HOUR_MS,
    });
    expect(RATE_LIMIT_RULES.SIGNIN_ADDRESS_MINUTE).toMatchObject({
      scope: 'signin.address.minute',
      limit: 30,
      windowMs: MINUTE_MS,
      blockMs: HOUR_MS,
    });
    expect(RATE_LIMIT_RULES.SIGNIN_ADDRESS_HOUR).toMatchObject({
      scope: 'signin.address.hour',
      limit: 300,
      windowMs: HOUR_MS,
      blockMs: HOUR_MS,
    });
    expect(RATE_LIMIT_RULES.REAUTH_SESSION_15M).toMatchObject({
      limit: 5,
      windowMs: 15 * MINUTE_MS,
      blockMs: HOUR_MS,
    });
    expect(RATE_LIMIT_RULES.PASSWORD_CHANGE_SESSION_15M).toMatchObject({ limit: 5 });
    expect(RATE_LIMIT_RULES.RECOVERY_REGEN_SESSION_15M).toMatchObject({ limit: 5 });
    expect(RATE_LIMIT_RULES.SECURITY_CREDENTIAL_ADDRESS_HOUR).toMatchObject({
      limit: 20,
      windowMs: HOUR_MS,
      blockMs: HOUR_MS,
    });
    expect(RATE_LIMIT_RULES.PRIVACY_CONTACT_ADDRESS_HOUR).toMatchObject({
      limit: 5,
      windowMs: HOUR_MS,
    });
    expect('blockMs' in RATE_LIMIT_RULES.PRIVACY_CONTACT_ADDRESS_HOUR).toBe(false);
  });
});

describe('RateLimitCounter with a mocked client', () => {
  it('allows up to the limit, then blocks without incrementing and returns whole-second Retry-After', async () => {
    const store = new FakeRateLimitStore();
    let now = Date.UTC(2026, 0, 1, 10, 15, 0);
    const counter = new RateLimitCounter(store, { hmacKey: HMAC_KEY, clock: () => now });
    const rule: RateLimitRule = { scope: 'test.hour', limit: 5, windowMs: HOUR_MS, blockMs: HOUR_MS };

    for (let i = 1; i <= 5; i += 1) {
      const decision = await counter.consume(rule, '203.0.113.10');
      expect(decision).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 5 - i });
    }
    expect(store.rowsForScope('test.hour')).toHaveLength(1);
    expect(store.rowsForScope('test.hour')[0]?.count).toBe(5);

    const blocked = await counter.consume(rule, '203.0.113.10');
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
    expect(store.rowsForScope('test.hour')[0]?.count).toBe(5);
    expect(store.rowsForScope('test.hour')[0]?.blockedUntilMs).toBe(now + HOUR_MS);

    // Further requests during the block do not increment the counter.
    now += 10 * MINUTE_MS;
    const stillBlocked = await counter.consume(rule, '203.0.113.10');
    expect(stillBlocked).toEqual({ allowed: false, retryAfterSeconds: 3000, remaining: 0 });
    expect(store.rowsForScope('test.hour')[0]?.count).toBe(5);

    // Once the block ends, the next request is allowed in the current window.
    now = Date.UTC(2026, 0, 1, 11, 15, 0);
    const afterBlock = await counter.consume(rule, '203.0.113.10');
    expect(afterBlock.allowed).toBe(true);
    expect(afterBlock.remaining).toBe(4);
  });

  it('does not increment any counter when one of several rules denies the request', async () => {
    const store = new FakeRateLimitStore();
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const counter = new RateLimitCounter(store, { hmacKey: HMAC_KEY, clock: () => now });
    const hourly: RateLimitRule = { scope: 'multi.hour', limit: 5, windowMs: HOUR_MS, blockMs: HOUR_MS };
    const daily: RateLimitRule = { scope: 'multi.day', limit: 2, windowMs: 24 * HOUR_MS, blockMs: HOUR_MS };

    const first = await counter.consumeAll([
      { rule: hourly, subject: 'addr' },
      { rule: daily, subject: 'addr' },
    ]);
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);
    const second = await counter.consumeAll([
      { rule: hourly, subject: 'addr' },
      { rule: daily, subject: 'addr' },
    ]);
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);

    const third = await counter.consumeAll([
      { rule: hourly, subject: 'addr' },
      { rule: daily, subject: 'addr' },
    ]);
    expect(third).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
    // The hourly counter was not incremented by the denied request.
    expect(store.rowsForScope('multi.hour')[0]?.count).toBe(2);
    expect(store.rowsForScope('multi.day')[0]?.count).toBe(2);
  });

  it('resets the count on a new window when there is no block', async () => {
    const store = new FakeRateLimitStore();
    let now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const counter = new RateLimitCounter(store, { hmacKey: HMAC_KEY, clock: () => now });
    const rule: RateLimitRule = { scope: 'window.only', limit: 2, windowMs: HOUR_MS };

    expect((await counter.consume(rule, 'subject')).allowed).toBe(true);
    expect((await counter.consume(rule, 'subject')).allowed).toBe(true);
    const denied = await counter.consume(rule, 'subject');
    expect(denied).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
    expect(store.rowsForScope('window.only')[0]?.count).toBe(2);

    now += HOUR_MS;
    const nextWindow = await counter.consume(rule, 'subject');
    expect(nextWindow.allowed).toBe(true);
    expect(nextWindow.remaining).toBe(1);
    expect(store.rowsForScope('window.only')).toHaveLength(2);
  });

  it('keeps a block active across a window rollover and never increments the new window while blocked', async () => {
    const store = new FakeRateLimitStore();
    let now = Date.UTC(2026, 0, 1, 10, 59, 30);
    const counter = new RateLimitCounter(store, { hmacKey: HMAC_KEY, clock: () => now });
    const rule: RateLimitRule = { scope: 'rollover', limit: 1, windowMs: HOUR_MS, blockMs: HOUR_MS };

    expect((await counter.consume(rule, 'subject')).allowed).toBe(true);
    const blocked = await counter.consume(rule, 'subject');
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
    expect(store.rowsForScope('rollover')[0]?.blockedUntilMs).toBe(
      Date.UTC(2026, 0, 1, 11, 59, 30),
    );

    now = Date.UTC(2026, 0, 1, 11, 0, 10);
    const duringRollover = await counter.consume(rule, 'subject');
    expect(duringRollover).toEqual({ allowed: false, retryAfterSeconds: 3560, remaining: 0 });
    expect(store.rowsForScope('rollover')).toHaveLength(1);
    expect(store.rowsForScope('rollover')[0]?.count).toBe(1);

    now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const allowedAgain = await counter.consume(rule, 'subject');
    expect(allowedAgain.allowed).toBe(true);
    expect(store.rowsForScope('rollover')).toHaveLength(2);
  });

  it('returns the remaining window seconds for window-only rules without setting blocked_until', async () => {
    const store = new FakeRateLimitStore();
    const now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const counter = new RateLimitCounter(store, { hmacKey: HMAC_KEY, clock: () => now });
    const rule: RateLimitRule = { scope: 'privacy.hour', limit: 2, windowMs: HOUR_MS };

    await counter.consume(rule, 'addr');
    await counter.consume(rule, 'addr');
    const denied = await counter.consume(rule, 'addr');
    expect(denied).toEqual({ allowed: false, retryAfterSeconds: 3600, remaining: 0 });
    expect(store.rowsForScope('privacy.hour')[0]?.count).toBe(2);
    expect(store.rowsForScope('privacy.hour')[0]?.blockedUntilMs).toBeNull();
  });

  it('requires at least one target', async () => {
    const store = new FakeRateLimitStore();
    const counter = new RateLimitCounter(store, { hmacKey: HMAC_KEY });
    await expect(counter.consumeAll([])).rejects.toThrow();
  });
});
