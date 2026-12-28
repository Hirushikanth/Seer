// Shared lifecycle job runner (architecture section 9.1):
//   - fixed job_name and deterministic run_key (UTC hour or date)
//   - singleton transaction advisory lock: pg_try_advisory_xact_lock(hashtext('seer:job:'||job_name))
//   - job_runs heartbeat row inserted/updated inside the same transaction; a run whose heartbeat is
//     older than 15 minutes may be marked FAILED by the next worker
//   - `ops.job.failure` audit with only scope (job name) and result_code in metadata
//
// Every job transaction assumes the lifecycle_worker NOLOGIN role with SET LOCAL ROLE.

import type { Pool, PoolClient } from 'pg';

export const STALE_RUN_HEARTBEAT_MINUTES = 15;
export const JOB_ERROR_MESSAGE_MAX = 300;
export const JOB_RESULT_CODE_MAX = 100;

export const BACKOFF_BASE_SECONDS = 60;
export const BACKOFF_CAP_SECONDS = 6 * 60 * 60; // 6 hours
export const BACKOFF_MAX_EXPONENT = 20;

export function jobLockKey(jobName: string): string {
  return `seer:job:${jobName}`;
}

// Deterministic UTC hour bucket for sub-daily jobs: 2026-12-29T12:00Z.
export function utcHourBucket(now: Date): string {
  return `${now.toISOString().slice(0, 13)}:00Z`;
}

// Deterministic UTC date bucket for daily jobs: 2026-12-29.
export function utcDateBucket(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function jobRunKey(jobName: string, bucket: string): string {
  return `${jobName}:${bucket}`;
}

// Retry backoff rule (recorded ruling): after the nth failed attempt the job waits
// min(60s * 2^(n-1), 6h) before it is eligible again (attempts=0 means no failure yet, eligible
// immediately). The same rule applies to JOURNAL_PENDING, JOURNALED and DB_ERASED rows.
export function backoffSecondsForAttempts(attempts: number): number {
  if (!Number.isInteger(attempts) || attempts <= 0) return 0;
  const exponent = Math.min(attempts - 1, BACKOFF_MAX_EXPONENT);
  return Math.min(BACKOFF_BASE_SECONDS * 2 ** exponent, BACKOFF_CAP_SECONDS);
}

// SQL mirror of backoffSecondsForAttempts for row claim eligibility (uses the row's `attempts`
// and `updated_at` columns).
export const BACKOFF_SQL = `CASE WHEN attempts = 0 THEN 0 ELSE LEAST(${BACKOFF_CAP_SECONDS}.0, ${BACKOFF_BASE_SECONDS}.0 * power(2, LEAST(attempts - 1, ${BACKOFF_MAX_EXPONENT}))) END`;

// Eligibility fragment for the three erasure tables, built from the same rule.
export const ERASURE_BACKOFF_ELIGIBILITY_SQL = `(updated_at + make_interval(secs => ${BACKOFF_SQL}) <= clock_timestamp())`;

export interface JobErrorInfo {
  readonly resultCode: string;
  readonly message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function errorCode(error: unknown): string | null {
  if (isRecord(error)) {
    const code = error['code'];
    if (typeof code === 'string' && code.length > 0 && code.length <= 32) return code;
  }
  return null;
}

export function describeJobError(error: unknown, fallbackCode = 'JOB_ERROR'): JobErrorInfo {
  const code = errorCode(error) ?? fallbackCode;
  const raw = error instanceof Error ? error.message : String(error);
  return {
    resultCode: code.slice(0, JOB_RESULT_CODE_MAX),
    message: raw.slice(0, JOB_ERROR_MESSAGE_MAX),
  };
}

export async function insertJobFailureAudit(
  client: PoolClient,
  jobName: string,
  resultCode: string,
): Promise<void> {
  const safeCode = resultCode.slice(0, JOB_RESULT_CODE_MAX) || 'JOB_FAILED';
  await client.query(
    `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
     VALUES (NULL, 'ops.job.failure', 'job_run', NULL, 'FAILURE', $1::jsonb)`,
    [JSON.stringify({ scope: jobName.slice(0, 100), result_code: safeCode })],
  );
}

export async function acquireSingletonLock(client: PoolClient, jobName: string): Promise<boolean> {
  const result = await client.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
    [jobLockKey(jobName)],
  );
  return result.rows[0]?.acquired === true;
}

export interface StaleRunResult {
  readonly marked: number;
}

// Mark RUNNING rows for this job whose heartbeat is older than 15 minutes FAILED, except the
// current run key (a same-key retry is taken over by the upsert below). Emits one
// ops.job.failure audit with result_code STALE_HEARTBEAT when any run is marked.
export async function markStaleJobRuns(
  client: PoolClient,
  jobName: string,
  exceptRunKey: string,
): Promise<StaleRunResult> {
  const result = await client.query<{ run_key: string }>(
    `UPDATE job_runs
        SET status = 'FAILED',
            finished_at = now(),
            last_error = COALESCE(last_error, 'STALE_HEARTBEAT')
      WHERE job_name = $1
        AND status = 'RUNNING'
        AND heartbeat_at < now() - make_interval(mins => $2)
        AND run_key <> $3
      RETURNING run_key`,
    [jobName, STALE_RUN_HEARTBEAT_MINUTES, exceptRunKey],
  );
  const marked = result.rowCount ?? 0;
  if (marked > 0) {
    await insertJobFailureAudit(client, jobName, 'STALE_HEARTBEAT');
  }
  return { marked };
}

export async function upsertRunningRun(
  client: PoolClient,
  jobName: string,
  runKey: string,
  workerId: string,
  now: Date,
): Promise<number> {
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
    [jobName, runKey, workerId, now],
  );
  return runRow.rows[0]?.attempts ?? 1;
}

export interface JobWorkResult {
  readonly status: 'SUCCEEDED' | 'FAILED';
  readonly processed: number;
  readonly resultCode?: string | null;
  readonly lastError?: string | null;
}

export interface JobRunContext {
  readonly now: Date;
  readonly logger: (message: string) => void;
}

export interface RunJobOptions {
  readonly pool: Pool;
  readonly jobName: string;
  readonly runKey: string;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly work: (client: PoolClient, context: JobRunContext) => Promise<JobWorkResult>;
}

export type JobRunStatus = 'SKIPPED_LOCK' | 'SUCCEEDED' | 'FAILED';

export interface RunJobResult {
  readonly started: boolean;
  readonly jobName: string;
  readonly runKey: string;
  readonly status: JobRunStatus;
  readonly processed: number;
  readonly attempts: number;
  readonly resultCode: string | null;
  readonly lastError: string | null;
}

export async function runJob(options: RunJobOptions): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const logger = options.logger ?? (() => undefined);
  const client = await options.pool.connect();
  let attempts = 0;

  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE lifecycle_worker');

    if (!(await acquireSingletonLock(client, options.jobName))) {
      await client.query('ROLLBACK');
      logger(`${options.jobName}: singleton lock held by another worker; exiting without a run`);
      return {
        started: false,
        jobName: options.jobName,
        runKey: options.runKey,
        status: 'SKIPPED_LOCK',
        processed: 0,
        attempts: 0,
        resultCode: null,
        lastError: null,
      };
    }

    await markStaleJobRuns(client, options.jobName, options.runKey);
    attempts = await upsertRunningRun(
      client,
      options.jobName,
      options.runKey,
      options.workerId,
      now,
    );

    const workResult = await options.work(client, { now, logger });

    const status = workResult.status;
    const lastError =
      workResult.lastError ??
      (status === 'FAILED' ? workResult.resultCode ?? 'JOB_FAILED' : null);
    if (status === 'FAILED') {
      await insertJobFailureAudit(
        client,
        options.jobName,
        workResult.resultCode ?? 'JOB_FAILED',
      );
    }
    const finishedAt = new Date();
    await client.query(
      `UPDATE job_runs
          SET status = $3,
              heartbeat_at = $4,
              finished_at = $4,
              last_error = $5
        WHERE job_name = $1 AND run_key = $2`,
      [options.jobName, options.runKey, status, finishedAt, lastError],
    );
    await client.query('COMMIT');

    return {
      started: true,
      jobName: options.jobName,
      runKey: options.runKey,
      status,
      processed: workResult.processed,
      attempts,
      resultCode: workResult.resultCode ?? null,
      lastError,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection may already be unusable; the pool will discard it.
    }
    const info = describeJobError(error);
    // Best-effort FAILED run row and failure audit in a fresh transaction.
    try {
      const failureClient = await options.pool.connect();
      try {
        await failureClient.query('BEGIN');
        await failureClient.query('SET LOCAL ROLE lifecycle_worker');
        await failureClient.query(
          `INSERT INTO job_runs (job_name, run_key, worker_id, status, attempts, started_at, heartbeat_at, finished_at, last_error)
           VALUES ($1, $2, $3, 'FAILED', 1, $4, $4, $4, $5)
           ON CONFLICT (job_name, run_key) DO UPDATE
             SET status = 'FAILED',
                 heartbeat_at = $4,
                 finished_at = $4,
                 last_error = $5`,
          [options.jobName, options.runKey, options.workerId, now, `${info.resultCode}: ${info.message}`.slice(0, 500)],
        );
        await insertJobFailureAudit(failureClient, options.jobName, info.resultCode);
        await failureClient.query('COMMIT');
      } catch {
        try {
          await failureClient.query('ROLLBACK');
        } catch {
          // ignore
        }
      } finally {
        failureClient.release();
      }
    } catch {
      // Database unreachable; nothing more can be recorded.
    }
    return {
      started: true,
      jobName: options.jobName,
      runKey: options.runKey,
      status: 'FAILED',
      processed: 0,
      attempts,
      resultCode: info.resultCode,
      lastError: info.message,
    };
  } finally {
    client.release();
  }
}
