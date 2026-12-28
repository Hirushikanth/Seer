import type { QueryResult, QueryResultRow } from 'pg';
import type { QueryExecutor } from '../../src/db/index.js';

// In-memory implementation of the auth_rate_limits queries issued by RateLimitCounter for unit
// tests of rate-limit wiring (mirrors the store in src/ratelimit/rate-limit-counter.spec.ts and
// exposes query() so composite fakes can route auth_rate_limits SQL to it).
export interface FakeRateLimitRow {
  readonly scope: string;
  readonly keyHash: Buffer;
  readonly windowStartMs: number;
  count: number;
  blockedUntilMs: number | null;
}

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

export function isRateLimitSql(text: string): boolean {
  return text.includes('auth_rate_limits');
}

export class FakeRateLimitStore {
  readonly rows: FakeRateLimitRow[] = [];

  query = async <R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: unknown[] = [],
  ): Promise<QueryResult<R>> => {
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
      return resultOf((first ? [{ blocked_until: new Date(first.blockedUntilMs ?? 0) }] : []) as unknown as R[]);
    }
    if (text.includes('INSERT INTO auth_rate_limits') && text.includes('DO NOTHING')) {
      const scope = values[0] as string;
      const keyHash = asBuffer(values[1]);
      const windowStartMs = asDate(values[2]).getTime();
      const exists = this.rows.some(
        (row) =>
          row.scope === scope && row.keyHash.equals(keyHash) && row.windowStartMs === windowStartMs,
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
    throw new Error(`Unexpected SQL in FakeRateLimitStore: ${text}`);
  };

  readonly client: QueryExecutor = {
    query: this.query,
  };

  withAuthTx = async <T>(fn: (client: QueryExecutor) => Promise<T>): Promise<T> =>
    fn(this.client);

  rowsForScope(scope: string): FakeRateLimitRow[] {
    return this.rows.filter((row) => row.scope === scope);
  }
}
