// Rate fetch and gap-fill job (architecture section 9.1, ADR-008/019).
//
// One short transaction per run holds the singleton transaction advisory lock and a
// per-provider:pair transaction advisory lock for every pair it processes. The run row
// in job_runs is inserted/updated inside the same transaction; successful rates are
// inserted with ON CONFLICT DO NOTHING against exchange_rates_fetched_key as global
// (user_id IS NULL) rows. No UPDATE or DELETE is ever issued against exchange_rates.
// Provider failures mark the run FAILED, still store any valid partial successes, and
// write an ops.job.failure audit event as lifecycle_worker.

import type { Pool } from 'pg';
import { addDays, isIsoDate, utcDateString } from './dates.js';
import {
  ALL_RATE_PAIRS,
  SUPPORTED_CURRENCIES,
  sourceForPair,
  type RatePair,
} from './pairs.js';
import {
  RateProviderError,
  type FetchedRate,
  type RateFetchWindow,
  type RateProvider,
  type RateProviderResult,
} from './rate-provider.js';

export const RATE_FETCH_JOB_NAME = 'rate-fetch';
export const RATE_FETCH_SINGLETON_LOCK = `seer:job:${RATE_FETCH_JOB_NAME}`;
export const DEFAULT_RATE_FETCH_HORIZON_DAYS = 30;

export type RateFetchMode = 'daily' | 'gap-fill';
export type RateFetchRunStatus = 'SKIPPED_LOCK' | 'SUCCEEDED' | 'FAILED';

export function runKeyForUtcDate(utcDate: string): string {
  return `${RATE_FETCH_JOB_NAME}:${utcDate}`;
}

// Architecture lock naming: per provider:pair.
export function pairLockKey(providerId: string, pair: RatePair): string {
  return `seer:job:${RATE_FETCH_JOB_NAME}:${providerId}:${pair.base}:${pair.quote}`;
}

export interface GapFillWindowInput {
  readonly latestGlobalRateDate: string | null;
  readonly today: string;
  readonly horizonDays: number;
}

export function computeGapFillWindow(input: GapFillWindowInput): RateFetchWindow | null {
  if (!Number.isInteger(input.horizonDays) || input.horizonDays < 1) {
    throw new Error('horizonDays must be a positive integer');
  }
  if (!isIsoDate(input.today)) throw new Error(`invalid today date: ${input.today}`);
  const horizonStart = addDays(input.today, -(input.horizonDays - 1));
  let start = horizonStart;
  if (input.latestGlobalRateDate !== null) {
    const latest = input.latestGlobalRateDate;
    if (!isIsoDate(latest)) throw new Error(`invalid latest rate date: ${latest}`);
    const nextDay = addDays(latest, 1);
    start = nextDay > horizonStart ? nextDay : horizonStart;
  }
  if (start > input.today) return null;
  return { kind: 'range', from: start, to: input.today };
}

const SUPPORTED_SET = new Set<string>(SUPPORTED_CURRENCIES);

export function validateFetchedRate(
  rate: Omit<FetchedRate, 'source'> & { readonly source: string },
  maxRateDate: string,
): string | null {
  if (!/^[A-Z]{3}$/.test(rate.base) || !/^[A-Z]{3}$/.test(rate.quote)) {
    return 'pair must be two uppercase three-letter currency codes';
  }
  if (rate.base === rate.quote) return 'pair base and quote must differ';
  if (!SUPPORTED_SET.has(rate.base) || !SUPPORTED_SET.has(rate.quote)) {
    return 'pair contains an unsupported currency';
  }
  if (!isIsoDate(rate.rateDate)) return 'rateDate must be YYYY-MM-DD';
  if (rate.rateDate < '2000-01-01' || rate.rateDate > maxRateDate) {
    return 'rateDate is outside the schema range';
  }
  if (!/^\d+(?:\.\d{1,10})?$/.test(rate.rate)) {
    return 'rate must be a positive decimal with at most 10 fractional digits';
  }
  const numeric = Number(rate.rate);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric >= 1_000_000_000_000_000) {
    return 'rate is outside allowed positive bounds';
  }
  if (
    typeof rate.source !== 'string' ||
    rate.source.length < 1 ||
    rate.source.length > 50 ||
    rate.source === 'MANUAL'
  ) {
    return 'source must be a non-manual source label of at most 50 characters';
  }
  if (rate.source !== sourceForPair(rate.base, rate.quote)) {
    return `source ${rate.source} does not match the pinned source policy`;
  }
  return null;
}

function summarizeErrors(errors: readonly RateProviderError[]): string {
  const codes = [...new Set(errors.map((error) => error.code))].join(',');
  const first = errors[0]?.message ?? 'provider failure';
  return `${errors.length} failure(s) [${codes}]: ${first}`.slice(0, 500);
}

export interface RateFetchJobOptions {
  readonly pool: Pool;
  readonly provider: RateProvider;
  readonly workerId: string;
  readonly mode: RateFetchMode;
  readonly now?: Date;
  readonly horizonDays?: number;
  readonly pairs?: readonly RatePair[];
  readonly logger?: (message: string) => void;
}

export interface RateFetchJobResult {
  readonly started: boolean;
  readonly status: RateFetchRunStatus;
  readonly runKey: string;
  readonly window: RateFetchWindow | null;
  readonly inserted: number;
  readonly skippedPairs: number;
  readonly errors: readonly RateProviderError[];
  readonly attempts: number;
}

export async function runRateFetchJob(
  options: RateFetchJobOptions,
): Promise<RateFetchJobResult> {
  const now = options.now ?? new Date();
  const today = utcDateString(now);
  const runKey = runKeyForUtcDate(today);
  const horizonDays = options.horizonDays ?? DEFAULT_RATE_FETCH_HORIZON_DAYS;
  if (!Number.isInteger(horizonDays) || horizonDays < 1) {
    throw new Error('horizonDays must be a positive integer');
  }
  const pairs = options.pairs ?? ALL_RATE_PAIRS;
  const logger = options.logger ?? (() => undefined);
  const client = await options.pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE lifecycle_worker');

    const singleton = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
      [RATE_FETCH_SINGLETON_LOCK],
    );
    if (!singleton.rows[0]?.acquired) {
      await client.query('ROLLBACK');
      logger(`rate-fetch ${options.mode}: singleton lock held by another worker; exiting without a run`);
      return {
        started: false,
        status: 'SKIPPED_LOCK',
        runKey,
        window: null,
        inserted: 0,
        skippedPairs: 0,
        errors: [],
        attempts: 0,
      };
    }

    const activePairs: RatePair[] = [];
    let skippedPairs = 0;
    for (const pair of pairs) {
      const lock = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        [pairLockKey(options.provider.id, pair)],
      );
      if (lock.rows[0]?.acquired) activePairs.push(pair);
      else skippedPairs += 1;
    }

    let window: RateFetchWindow | null;
    if (options.mode === 'daily') {
      window = { kind: 'date', date: today };
    } else {
      const latest = await client.query<{ latest: string | null }>(
        `SELECT max(rate_date)::text AS latest
           FROM exchange_rates
          WHERE user_id IS NULL`,
      );
      window = computeGapFillWindow({
        latestGlobalRateDate: latest.rows[0]?.latest ?? null,
        today,
        horizonDays,
      });
    }

    const runRow = await client.query<{ attempts: number }>(
      `INSERT INTO job_runs (job_name, run_key, worker_id, status, attempts, started_at, heartbeat_at, finished_at, last_error)
       VALUES ($1, $2, $3, 'RUNNING', 1, $4, $4, NULL, NULL)
       ON CONFLICT (job_name, run_key) DO UPDATE
         SET worker_id = EXCLUDED.worker_id,
             status = 'RUNNING',
             attempts = job_runs.attempts + 1,
             started_at = EXCLUDED.started_at,
             heartbeat_at = EXCLUDED.heartbeat_at,
             finished_at = NULL,
             last_error = NULL
       RETURNING attempts`,
      [RATE_FETCH_JOB_NAME, runKey, options.workerId, now],
    );
    const attempts = runRow.rows[0]?.attempts ?? 1;

    let providerResult: RateProviderResult = { rates: [], errors: [] };
    if (window !== null && activePairs.length > 0) {
      try {
        providerResult = await options.provider.fetchRates({ pairs: activePairs, window });
      } catch (error) {
        const message =
          error instanceof Error ? error.message.slice(0, 120) : 'provider threw an unexpected error';
        providerResult = {
          rates: [],
          errors: activePairs.map(
            (pair) => new RateProviderError('PROVIDER_FAILURE', message, pair, window),
          ),
        };
      }
    }

    const errors: RateProviderError[] = [...providerResult.errors];
    const maxRateDate = addDays(utcDateString(new Date()), 1);
    let inserted = 0;

    for (const rate of providerResult.rates) {
      const validation = validateFetchedRate(rate, maxRateDate);
      if (validation !== null) {
        const pair = { base: rate.base, quote: rate.quote };
        const rateWindow: RateFetchWindow = window ?? { kind: 'date', date: rate.rateDate };
        errors.push(new RateProviderError('INVALID_RATE', validation, pair, rateWindow));
        continue;
      }
      const result = await client.query<{ id: string }>(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES (NULL, $1::char(3), $2::char(3), $3::date, $4::numeric, $5)
         ON CONFLICT (base, quote, rate_date, source) WHERE user_id IS NULL DO NOTHING
         RETURNING id::text AS id`,
        [rate.base, rate.quote, rate.rateDate, rate.rate, rate.source],
      );
      inserted += result.rowCount ?? 0;
    }

    const status: 'SUCCEEDED' | 'FAILED' = errors.length > 0 ? 'FAILED' : 'SUCCEEDED';
    const lastError = errors.length > 0 ? summarizeErrors(errors) : null;
    const finishedAt = new Date();

    if (errors.length > 0) {
      const resultCode = [...new Set(errors.map((error) => error.code))].join(',').slice(0, 100);
      await client.query(
        `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
         VALUES (NULL, 'ops.job.failure', 'job_run', NULL, 'FAILURE', $1::jsonb)`,
        [JSON.stringify({ scope: RATE_FETCH_JOB_NAME, result_code: resultCode })],
      );
    }

    await client.query(
      `UPDATE job_runs
          SET status = $3,
              heartbeat_at = $4,
              finished_at = $4,
              last_error = $5
        WHERE job_name = $1 AND run_key = $2`,
      [RATE_FETCH_JOB_NAME, runKey, status, finishedAt, lastError],
    );
    await client.query('COMMIT');

    logger(
      `rate-fetch ${options.mode} ${status} run_key=${runKey} inserted=${inserted} skipped=${skippedPairs} errors=${errors.length}`,
    );
    return {
      started: true,
      status,
      runKey,
      window,
      inserted,
      skippedPairs,
      errors,
      attempts,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection may already be unusable; the pool will discard it.
    }
    throw error;
  } finally {
    client.release();
  }
}
