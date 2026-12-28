import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createWorkerPool } from '../../src/db/worker-pool.js';
import { addDays, utcDateString } from '../../src/rates/dates.js';
import { sourceForPair, type RatePair } from '../../src/rates/pairs.js';
import {
  RateProviderError,
  type FetchedRate,
  type RateProvider,
  type RateProviderRequest,
  type RateProviderResult,
} from '../../src/rates/rate-provider.js';
import {
  pairLockKey,
  RATE_FETCH_SINGLETON_LOCK,
  runRateFetchJob,
} from '../../src/rates/rate-fetch.job.js';

const envFile = process.env['SEER_WORKER_TEST_ENV_FILE'];
if (envFile) process.loadEnvFile(envFile);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required; run integration tests through apps/worker/test/integration/run.sh`,
    );
  }
  return value;
}

const ownerUrl = requireEnv('SEER_TEST_DB_OWNER_URL');
const workerUrl = requireEnv('SEER_TEST_DB_LIFECYCLE_WORKER_URL');
const today = utcDateString(new Date());
const fixedNow = new Date(`${today}T12:00:00.000Z`);

let pool: pg.Pool;

async function withOwner<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

class FakeRateProvider implements RateProvider {
  readonly id = 'frankfurter';
  readonly requests: RateProviderRequest[] = [];
  private readonly respond: (
    request: RateProviderRequest,
  ) => RateProviderResult | Promise<RateProviderResult>;

  constructor(
    respond: (request: RateProviderRequest) => RateProviderResult | Promise<RateProviderResult>,
  ) {
    this.respond = respond;
  }

  async fetchRates(request: RateProviderRequest): Promise<RateProviderResult> {
    this.requests.push({ pairs: [...request.pairs], window: request.window });
    return this.respond(request);
  }
}

function makeRate(pair: RatePair, date: string, value?: string): FetchedRate {
  const rate = value ?? (pair.quote === 'LKR' ? '333.5' : pair.base === 'LKR' ? '0.003' : '0.92');
  return {
    base: pair.base,
    quote: pair.quote,
    rateDate: date,
    rate,
    source: sourceForPair(pair.base, pair.quote),
  };
}

async function createUser(): Promise<string> {
  const username = `wtest_${randomBytes(6).toString('hex')}`;
  return withOwner(async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO users (username, password_hash, reporting_currency, adult_attested_at, terms_version, privacy_notice_version)
       VALUES ($1, 'integration-test-not-a-real-hash', 'LKR', now(), 'v1', 'v1')
       RETURNING id::text AS id`,
      [username],
    );
    const id = inserted.rows[0]?.id;
    if (!id) throw new Error('failed to create fixture user');
    return id;
  });
}

async function failureAuditCount(): Promise<number> {
  return withOwner(async (client) => {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_events WHERE action = 'ops.job.failure'`,
    );
    return result.rows[0]?.n ?? 0;
  });
}

async function latestFailureAuditId(): Promise<string | null> {
  return withOwner(async (client) => {
    const result = await client.query<{ id: string | null }>(
      `SELECT max(id)::text AS id FROM audit_events WHERE action = 'ops.job.failure'`,
    );
    return result.rows[0]?.id ?? null;
  });
}

describe('rate fetch job integration (PostgreSQL 16, lifecycle_worker)', () => {
  beforeAll(() => {
    pool = createWorkerPool(workerUrl);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await withOwner(async (client) => {
      await client.query('DELETE FROM exchange_rates');
      await client.query('DELETE FROM job_runs');
    });
  });

  it('inserts global fetched rates as lifecycle_worker through the amended policy', async () => {
    const pairs: RatePair[] = [
      { base: 'USD', quote: 'LKR' },
      { base: 'USD', quote: 'EUR' },
      { base: 'LKR', quote: 'USD' },
    ];
    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs.map((pair) => makeRate(pair, today)),
      errors: [],
    }));

    const policy = await withOwner(async (client) =>
      client.query<{ policyname: string; cmd: string; roles: string }>(
        `SELECT policyname, cmd, roles::text AS roles
           FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'exchange_rates' AND policyname = 'rate_insert_fetched'`,
      ),
    );
    expect(policy.rows).toEqual([
      { policyname: 'rate_insert_fetched', cmd: 'INSERT', roles: '{lifecycle_worker}' },
    ]);

    const failureAuditsBefore = await failureAuditCount();
    const latestFailureAuditBefore = await latestFailureAuditId();
    const result = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-1',
      mode: 'daily',
      now: fixedNow,
      pairs,
    });

    expect(result).toMatchObject({
      started: true,
      status: 'SUCCEEDED',
      runKey: `rate-fetch:${today}`,
      window: { kind: 'date', date: today },
      inserted: 3,
      skippedPairs: 0,
      attempts: 1,
    });
    expect(result.errors).toEqual([]);
    // Success path: no ops.job.failure audit row is written.
    expect(await failureAuditCount()).toBe(failureAuditsBefore);
    expect(await latestFailureAuditId()).toBe(latestFailureAuditBefore);

    const rows = await withOwner(async (client) =>
      (
        await client.query(
          `SELECT user_id::text AS user_id, btrim(base::text) AS base, btrim(quote::text) AS quote,
                  rate_date::text AS rate_date, rate::text AS rate, source
             FROM exchange_rates
            ORDER BY base, quote`,
        )
      ).rows,
    );
    expect(rows).toEqual([
      { user_id: null, base: 'LKR', quote: 'USD', rate_date: today, rate: '0.003', source: 'CBSL' },
      { user_id: null, base: 'USD', quote: 'EUR', rate_date: today, rate: '0.92', source: 'FRANKFURTER' },
      { user_id: null, base: 'USD', quote: 'LKR', rate_date: today, rate: '333.5', source: 'CBSL' },
    ]);

    const runs = await withOwner(async (client) =>
      (
        await client.query(
          `SELECT job_name, run_key, worker_id, status, attempts, finished_at IS NOT NULL AS finished, last_error
             FROM job_runs`,
        )
      ).rows,
    );
    expect(runs).toEqual([
      {
        job_name: 'rate-fetch',
        run_key: `rate-fetch:${today}`,
        worker_id: 'worker-int-1',
        status: 'SUCCEEDED',
        attempts: 1,
        finished: true,
        last_error: null,
      },
    ]);
  });

  it('is idempotent on re-run: ON CONFLICT inserts no duplicates and changes nothing', async () => {
    const pairs: RatePair[] = [
      { base: 'USD', quote: 'LKR' },
      { base: 'EUR', quote: 'USD' },
    ];
    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs.map((pair) => makeRate(pair, today)),
      errors: [],
    }));

    const first = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-idem',
      mode: 'daily',
      now: fixedNow,
      pairs,
    });
    expect(first.inserted).toBe(2);
    const snapshot = async () =>
      withOwner(async (client) =>
        (
          await client.query(
            `SELECT id::text AS id, btrim(base::text) AS base, btrim(quote::text) AS quote,
                    rate_date::text AS rate_date, rate::text AS rate, source,
                    fetched_at::text AS fetched_at
               FROM exchange_rates ORDER BY id`,
          )
        ).rows,
      );
    const before = await snapshot();

    const second = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-idem',
      mode: 'daily',
      now: fixedNow,
      pairs,
    });
    expect(second.inserted).toBe(0);
    expect(second.status).toBe('SUCCEEDED');
    expect(second.attempts).toBe(2);
    expect(await snapshot()).toEqual(before);
    expect(provider.requests).toHaveLength(2);

    const runs = await withOwner(async (client) =>
      (
        await client.query<{ status: string; attempts: number; n: number }>(
          `SELECT status, attempts, (SELECT count(*)::int FROM job_runs) AS n FROM job_runs`,
        )
      ).rows,
    );
    expect(runs).toEqual([{ status: 'SUCCEEDED', attempts: 2, n: 1 }]);
  });

  it('never touches manual rows while inserting a global fetched row for the same pair/date', async () => {
    const userId = await createUser();
    await withOwner(async (client) => {
      await client.query(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES ($1, 'USD', 'LKR', $2::date, 350, 'MANUAL')`,
        [userId, today],
      );
    });
    const manualSnapshot = async () =>
      withOwner(async (client) =>
        (
          await client.query(
            `SELECT id::text AS id, user_id::text AS user_id, btrim(base::text) AS base,
                    btrim(quote::text) AS quote, rate_date::text AS rate_date, rate::text AS rate,
                    source, fetched_at::text AS fetched_at
               FROM exchange_rates WHERE user_id = $1`,
            [userId],
          )
        ).rows,
      );
    const manualBefore = await manualSnapshot();

    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs.map((pair) => makeRate(pair, today, '333.5')),
      errors: [],
    }));
    const result = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-manual',
      mode: 'daily',
      now: fixedNow,
      pairs: [{ base: 'USD', quote: 'LKR' }],
    });

    expect(result.status).toBe('SUCCEEDED');
    expect(result.inserted).toBe(1);
    expect(await manualSnapshot()).toEqual(manualBefore);
    const globalRows = await withOwner(async (client) =>
      (
        await client.query(
          `SELECT user_id::text AS user_id, rate::text AS rate, source
             FROM exchange_rates WHERE user_id IS NULL`,
        )
      ).rows,
    );
    expect(globalRows).toEqual([{ user_id: null, rate: '333.5', source: 'CBSL' }]);
  });

  it('marks a partial provider failure FAILED, stores valid rows, and audits ops.job.failure', async () => {
    const auditsBefore = await failureAuditCount();
    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs
        .filter((pair) => pair.quote !== 'LKR')
        .map((pair) => makeRate(pair, today, '0.92')),
      errors: request.pairs
        .filter((pair) => pair.quote === 'LKR')
        .map(
          (pair) =>
            new RateProviderError(
              'PINNED_SOURCE_UNAVAILABLE',
              'CBSL unavailable; no fallback requested',
              pair,
              request.window,
            ),
        ),
    }));

    const result = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-fail',
      mode: 'daily',
      now: fixedNow,
      pairs: [
        { base: 'USD', quote: 'LKR' },
        { base: 'USD', quote: 'EUR' },
      ],
    });

    expect(result.status).toBe('FAILED');
    expect(result.inserted).toBe(1);
    expect(result.errors.map((error) => error.code)).toEqual(['PINNED_SOURCE_UNAVAILABLE']);

    const rows = await withOwner(async (client) =>
      (
        await client.query(
          `SELECT btrim(base::text) AS base, btrim(quote::text) AS quote, source
             FROM exchange_rates`,
        )
      ).rows,
    );
    expect(rows).toEqual([{ base: 'USD', quote: 'EUR', source: 'FRANKFURTER' }]);

    const run = await withOwner(async (client) =>
      (
        await client.query<{
          status: string;
          finished: boolean;
          last_error: string | null;
          attempts: number;
        }>(
          `SELECT status, finished_at IS NOT NULL AS finished, last_error, attempts
             FROM job_runs WHERE job_name = 'rate-fetch' AND run_key = $1`,
          [`rate-fetch:${today}`],
        )
      ).rows[0],
    );
    expect(run?.status).toBe('FAILED');
    expect(run?.finished).toBe(true);
    expect(run?.attempts).toBe(1);
    expect(run?.last_error).toContain('PINNED_SOURCE_UNAVAILABLE');

    expect(await failureAuditCount()).toBe(auditsBefore + 1);
    const audit = await withOwner(async (client) =>
      (
        await client.query<{
          actor_id: string | null;
          action: string;
          target_type: string;
          target_id: string | null;
          outcome: string;
          metadata: Record<string, unknown>;
        }>(
          `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
                  outcome, metadata
             FROM audit_events
            WHERE action = 'ops.job.failure'
            ORDER BY id DESC LIMIT 1`,
        )
      ).rows[0],
    );
    expect(audit).toEqual({
      actor_id: null,
      action: 'ops.job.failure',
      target_type: 'job_run',
      target_id: null,
      outcome: 'FAILURE',
      metadata: { scope: 'rate-fetch', result_code: 'PINNED_SOURCE_UNAVAILABLE' },
    });
  });

  it('marks a total provider failure FAILED with no rows and records the audit event', async () => {
    const auditsBefore = await failureAuditCount();
    const provider = new FakeRateProvider((request) => ({
      rates: [],
      errors: request.pairs.map(
        (pair) => new RateProviderError('HTTP', 'upstream returned HTTP 503', pair, request.window),
      ),
    }));
    const result = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-total-fail',
      mode: 'daily',
      now: fixedNow,
      pairs: [
        { base: 'USD', quote: 'LKR' },
        { base: 'LKR', quote: 'USD' },
      ],
    });

    expect(result.status).toBe('FAILED');
    expect(result.inserted).toBe(0);
    expect(result.errors).toHaveLength(2);
    const count = await withOwner(async (client) => {
      const rates = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM exchange_rates`,
      );
      const runs = await client.query<{ status: string; last_error: string | null }>(
        `SELECT status, last_error FROM job_runs`,
      );
      return { rates: rates.rows[0]?.n, runs: runs.rows };
    });
    expect(count.rates).toBe(0);
    expect(count.runs).toHaveLength(1);
    expect(count.runs[0]?.status).toBe('FAILED');
    expect(count.runs[0]?.last_error).toContain('HTTP');
    expect(await failureAuditCount()).toBe(auditsBefore + 1);
  });

  it('exits cleanly without a run when the singleton advisory lock is held', async () => {
    const locker = new pg.Client({ connectionString: workerUrl });
    await locker.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SET LOCAL ROLE lifecycle_worker');
      const acquired = await locker.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        [RATE_FETCH_SINGLETON_LOCK],
      );
      expect(acquired.rows[0]?.acquired).toBe(true);

      const provider = new FakeRateProvider((request) => ({
        rates: request.pairs.map((pair) => makeRate(pair, today)),
        errors: [],
      }));
      const blocked = await runRateFetchJob({
        pool,
        provider,
        workerId: 'worker-int-lock',
        mode: 'daily',
        now: fixedNow,
        pairs: [{ base: 'USD', quote: 'LKR' }],
      });
      expect(blocked).toMatchObject({
        started: false,
        status: 'SKIPPED_LOCK',
        inserted: 0,
        skippedPairs: 0,
        attempts: 0,
        errors: [],
      });
      expect(provider.requests).toHaveLength(0);
      const runCount = await withOwner(async (client) => {
        const result = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM job_runs`,
        );
        return result.rows[0]?.n;
      });
      expect(runCount).toBe(0);

      await locker.query('ROLLBACK');

      const allowed = await runRateFetchJob({
        pool,
        provider,
        workerId: 'worker-int-lock',
        mode: 'daily',
        now: fixedNow,
        pairs: [{ base: 'USD', quote: 'LKR' }],
      });
      expect(allowed.status).toBe('SUCCEEDED');
      expect(allowed.attempts).toBe(1);
      expect(allowed.inserted).toBe(1);
    } finally {
      await locker.end();
    }
  });

  it('skips only the pair whose per-pair advisory lock is held, then fetches it after release', async () => {
    const lockedPair: RatePair = { base: 'USD', quote: 'LKR' };
    const locker = new pg.Client({ connectionString: workerUrl });
    await locker.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SET LOCAL ROLE lifecycle_worker');
      const acquired = await locker.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        [pairLockKey('frankfurter', lockedPair)],
      );
      expect(acquired.rows[0]?.acquired).toBe(true);

      const provider = new FakeRateProvider((request) => ({
        rates: request.pairs.map((pair) => makeRate(pair, today)),
        errors: [],
      }));
      const first = await runRateFetchJob({
        pool,
        provider,
        workerId: 'worker-int-pair-lock',
        mode: 'daily',
        now: fixedNow,
        pairs: [lockedPair, { base: 'USD', quote: 'EUR' }],
      });
      expect(first).toMatchObject({
        status: 'SUCCEEDED',
        inserted: 1,
        skippedPairs: 1,
        attempts: 1,
      });
      expect(provider.requests[0]?.pairs).toEqual([{ base: 'USD', quote: 'EUR' }]);
      const firstRows = await withOwner(async (client) =>
        (
          await client.query<{ base: string; quote: string }>(
            `SELECT btrim(base::text) AS base, btrim(quote::text) AS quote FROM exchange_rates`,
          )
        ).rows,
      );
      expect(firstRows).toEqual([{ base: 'USD', quote: 'EUR' }]);

      await locker.query('ROLLBACK');

      const second = await runRateFetchJob({
        pool,
        provider,
        workerId: 'worker-int-pair-lock',
        mode: 'daily',
        now: fixedNow,
        pairs: [lockedPair, { base: 'USD', quote: 'EUR' }],
      });
      expect(second).toMatchObject({
        status: 'SUCCEEDED',
        inserted: 1,
        skippedPairs: 0,
        attempts: 2,
      });
      expect(provider.requests[1]?.pairs).toHaveLength(2);
      const rows = await withOwner(async (client) =>
        (
          await client.query<{ base: string; quote: string }>(
            `SELECT btrim(base::text) AS base, btrim(quote::text) AS quote
               FROM exchange_rates ORDER BY base, quote`,
          )
        ).rows,
      );
      expect(rows).toEqual([
        { base: 'USD', quote: 'EUR' },
        { base: 'USD', quote: 'LKR' },
      ]);
    } finally {
      await locker.end();
    }
  });

  it('bounds startup gap-fill to the horizon when nothing is stored and resumes on the next run', async () => {
    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs.map((pair) =>
        makeRate(
          pair,
          request.window.kind === 'range' ? request.window.from : today,
        ),
      ),
      errors: [],
    }));

    const first = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-gap',
      mode: 'gap-fill',
      now: fixedNow,
      horizonDays: 5,
      pairs: [{ base: 'USD', quote: 'LKR' }],
    });
    expect(first.status).toBe('SUCCEEDED');
    expect(first.inserted).toBe(1);
    expect(first.window).toEqual({ kind: 'range', from: addDays(today, -4), to: today });
    expect(provider.requests[0]?.window).toEqual({
      kind: 'range',
      from: addDays(today, -4),
      to: today,
    });

    const second = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-gap',
      mode: 'gap-fill',
      now: fixedNow,
      horizonDays: 5,
      pairs: [{ base: 'USD', quote: 'LKR' }],
    });
    expect(second.status).toBe('SUCCEEDED');
    expect(second.inserted).toBe(1);
    expect(provider.requests[1]?.window).toEqual({
      kind: 'range',
      from: addDays(today, -3),
      to: today,
    });
  });

  it('starts gap-fill after the latest global rate date within the horizon and ignores manual rows', async () => {
    const userId = await createUser();
    const latestGlobal = addDays(today, -2);
    await withOwner(async (client) => {
      await client.query(
        `INSERT INTO exchange_rates (base, quote, rate_date, rate, source)
         VALUES ('USD', 'EUR', $1::date, 1.11, 'FRANKFURTER')`,
        [latestGlobal],
      );
      await client.query(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES ($1, 'USD', 'EUR', $2::date, 1.2, 'MANUAL')`,
        [userId, addDays(today, -1)],
      );
    });

    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs.map((pair) =>
        makeRate(pair, request.window.kind === 'range' ? request.window.to : today),
      ),
      errors: [],
    }));
    const result = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-gap-latest',
      mode: 'gap-fill',
      now: fixedNow,
      horizonDays: 30,
      pairs: [{ base: 'USD', quote: 'EUR' }],
    });
    expect(result.status).toBe('SUCCEEDED');
    expect(result.inserted).toBe(1);
    expect(result.window).toEqual({
      kind: 'range',
      from: addDays(latestGlobal, 1),
      to: today,
    });
    const globalDates = await withOwner(async (client) =>
      (
        await client.query<{ rate_date: string }>(
          `SELECT rate_date::text AS rate_date FROM exchange_rates
            WHERE user_id IS NULL ORDER BY rate_date`,
        )
      ).rows.map((row) => row.rate_date),
    );
    expect(globalDates).toEqual([latestGlobal, today]);
  });

  it('caps a stale latest stored date to the horizon bound', async () => {
    const stale = addDays(today, -100);
    await withOwner(async (client) => {
      await client.query(
        `INSERT INTO exchange_rates (base, quote, rate_date, rate, source)
         VALUES ('USD', 'EUR', $1::date, 1.11, 'FRANKFURTER')`,
        [stale],
      );
    });
    const provider = new FakeRateProvider((request) => ({
      rates: request.pairs.map((pair) =>
        makeRate(pair, request.window.kind === 'range' ? request.window.from : today),
      ),
      errors: [],
    }));
    const result = await runRateFetchJob({
      pool,
      provider,
      workerId: 'worker-int-gap-stale',
      mode: 'gap-fill',
      now: fixedNow,
      horizonDays: 5,
      pairs: [{ base: 'USD', quote: 'EUR' }],
    });
    expect(result.status).toBe('SUCCEEDED');
    expect(result.window).toEqual({ kind: 'range', from: addDays(today, -4), to: today });
    expect(provider.requests[0]?.window).toEqual({
      kind: 'range',
      from: addDays(today, -4),
      to: today,
    });
  });

  it('enforces the lookup policy at SQL level via lifecycle_worker (latest <= date, manual wins, no inverse)', async () => {
    const user1 = await createUser();
    const user2 = await createUser();
    await withOwner(async (client) => {
      await client.query(
        `INSERT INTO exchange_rates (base, quote, rate_date, rate, source) VALUES
           ('USD', 'LKR', $1::date, 300, 'FRANKFURTER'),
           ('USD', 'LKR', $2::date, 290, 'FRANKFURTER'),
           ('USD', 'EUR', $1::date, 0.9, 'FRANKFURTER')`,
        [today, addDays(today, -1)],
      );
      await client.query(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES ($1, 'USD', 'LKR', $2::date, 310, 'MANUAL')`,
        [user1, today],
      );
    });

    const lookup = async (
      base: string,
      quote: string,
      date: string,
      userId: string,
    ): Promise<Record<string, unknown> | null> => {
      const client = new pg.Client({ connectionString: workerUrl });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE lifecycle_worker');
        const result = await client.query(
          `SELECT rate::text AS rate, rate_date::text AS rate_date, source, user_id::text AS user_id
             FROM exchange_rates
            WHERE base = $1::char(3)
              AND quote = $2::char(3)
              AND rate_date <= $3::date
              AND (user_id = $4::uuid OR user_id IS NULL)
            ORDER BY rate_date DESC, (user_id IS NOT NULL) DESC, fetched_at DESC
            LIMIT 1`,
          [base, quote, date, userId],
        );
        await client.query('COMMIT');
        return (result.rows[0] as Record<string, unknown> | undefined) ?? null;
      } finally {
        await client.end();
      }
    };

    expect(await lookup('USD', 'LKR', today, user1)).toEqual({
      rate: '310',
      rate_date: today,
      source: 'MANUAL',
      user_id: user1,
    });
    expect(await lookup('USD', 'LKR', today, user2)).toEqual({
      rate: '300',
      rate_date: today,
      source: 'FRANKFURTER',
      user_id: null,
    });
    expect(await lookup('USD', 'LKR', addDays(today, -1), user1)).toEqual({
      rate: '290',
      rate_date: addDays(today, -1),
      source: 'FRANKFURTER',
      user_id: null,
    });
    expect(await lookup('USD', 'LKR', addDays(today, -2), user1)).toBeNull();
    expect(await lookup('EUR', 'USD', today, user1)).toBeNull();
    expect(await lookup('USD', 'EUR', today, user1)).toEqual({
      rate: '0.9',
      rate_date: today,
      source: 'FRANKFURTER',
      user_id: null,
    });
  });
});
