// Daily audit retention (architecture section 9.1; M6 checklist).
//
// Deletes audit_events older than 12 months ONLY, connecting through the dedicated
// audit_maintenance login pool and assuming the audit_maintenance role. guard_audit (SE122)
// permits deletes only to that role and only for rows older than 12 months. The audit_maintenance
// role has no grant on job_runs or audit_events insert, so the singleton advisory lock is taken
// on the audit_maintenance connection while job_runs status/heartbeat and the ops.job.failure
// audit are written on the lifecycle_worker connection. Batch bounds mirror the retention purge:
// AUDIT_RETENTION_BATCH_SIZE rows per statement, at most AUDIT_RETENTION_MAX_BATCHES per run.

import type { Pool, PoolClient } from 'pg';
import {
  acquireSingletonLock,
  describeJobError,
  insertJobFailureAudit,
  jobRunKey,
  markStaleJobRuns,
  upsertRunningRun,
  utcDateBucket,
  type RunJobResult,
} from './job-runner.js';

export const AUDIT_RETENTION_JOB_NAME = 'audit-retention';
export const AUDIT_RETENTION_BATCH_SIZE = 500;
export const AUDIT_RETENTION_MAX_BATCHES = 20;

export function auditRetentionRunKey(now: Date): string {
  return jobRunKey(AUDIT_RETENTION_JOB_NAME, utcDateBucket(now));
}

export interface AuditRetentionJobOptions {
  readonly lifecyclePool: Pool;
  readonly auditPool: Pool;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
  readonly maxBatches?: number;
}

const AUDIT_RETENTION_DELETE_SQL = `WITH doomed AS (
  SELECT ctid
    FROM audit_events
   WHERE occurred_at < now() - interval '12 months'
   LIMIT $1
)
DELETE FROM audit_events WHERE ctid IN (SELECT ctid FROM doomed)`;

async function recordFailedRun(
  lifecyclePool: Pool,
  jobName: string,
  runKey: string,
  workerId: string,
  now: Date,
  error: unknown,
): Promise<RunJobResult> {
  const info = describeJobError(error);
  try {
    const client = await lifecyclePool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE lifecycle_worker');
      await client.query(
        `INSERT INTO job_runs (job_name, run_key, worker_id, status, attempts, started_at, heartbeat_at, finished_at, last_error)
         VALUES ($1, $2, $3, 'FAILED', 1, $4, $4, $4, $5)
         ON CONFLICT (job_name, run_key) DO UPDATE
           SET status = 'FAILED',
               heartbeat_at = $4,
               finished_at = $4,
               last_error = $5`,
        [jobName, runKey, workerId, now, `${info.resultCode}: ${info.message}`.slice(0, 500)],
      );
      await insertJobFailureAudit(client, jobName, info.resultCode);
      await client.query('COMMIT');
    } catch {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
    } finally {
      client.release();
    }
  } catch {
    // lifecycle pool unreachable; nothing more can be recorded.
  }
  return {
    started: true,
    jobName,
    runKey,
    status: 'FAILED',
    processed: 0,
    attempts: 0,
    resultCode: info.resultCode,
    lastError: info.message,
  };
}

export async function runAuditRetentionJob(
  options: AuditRetentionJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = auditRetentionRunKey(now);
  const batchSize = options.batchSize ?? AUDIT_RETENTION_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? AUDIT_RETENTION_MAX_BATCHES;

  let auditClient: PoolClient;
  try {
    auditClient = await options.auditPool.connect();
  } catch (error) {
    return recordFailedRun(
      options.lifecyclePool,
      AUDIT_RETENTION_JOB_NAME,
      runKey,
      options.workerId,
      now,
      error,
    );
  }

  try {
    await auditClient.query('BEGIN');
    await auditClient.query('SET LOCAL ROLE audit_maintenance');
    if (!(await acquireSingletonLock(auditClient, AUDIT_RETENTION_JOB_NAME))) {
      await auditClient.query('ROLLBACK');
      auditClient.release();
      options.logger?.(
        `${AUDIT_RETENTION_JOB_NAME}: singleton lock held by another worker; exiting without a run`,
      );
      return {
        started: false,
        jobName: AUDIT_RETENTION_JOB_NAME,
        runKey,
        status: 'SKIPPED_LOCK',
        processed: 0,
        attempts: 0,
        resultCode: null,
        lastError: null,
      };
    }
  } catch (error) {
    try {
      await auditClient.query('ROLLBACK');
    } catch {
      // ignore
    }
    auditClient.release();
    return recordFailedRun(
      options.lifecyclePool,
      AUDIT_RETENTION_JOB_NAME,
      runKey,
      options.workerId,
      now,
      error,
    );
  }

  let lifecycleClient: PoolClient | null = null;
  let lifecycleOpen = false;
  let attempts = 0;
  try {
    lifecycleClient = await options.lifecyclePool.connect();
    await lifecycleClient.query('BEGIN');
    lifecycleOpen = true;
    await lifecycleClient.query('SET LOCAL ROLE lifecycle_worker');
    await markStaleJobRuns(lifecycleClient, AUDIT_RETENTION_JOB_NAME, runKey);
    attempts = await upsertRunningRun(
      lifecycleClient,
      AUDIT_RETENTION_JOB_NAME,
      runKey,
      options.workerId,
      now,
    );

    let total = 0;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const result = await auditClient.query(AUDIT_RETENTION_DELETE_SQL, [batchSize]);
      const count = result.rowCount ?? 0;
      total += count;
      if (count < batchSize) break;
    }

    // Commit the delete transaction first so the advisory lock is released only after all
    // bounded deletes are durable.
    await auditClient.query('COMMIT');
    const finishedAt = new Date();
    await lifecycleClient.query(
      `UPDATE job_runs
          SET status = 'SUCCEEDED',
              heartbeat_at = $3,
              finished_at = $3,
              last_error = NULL
        WHERE job_name = $1 AND run_key = $2`,
      [AUDIT_RETENTION_JOB_NAME, runKey, finishedAt],
    );
    await lifecycleClient.query('COMMIT');
    lifecycleOpen = false;
    return {
      started: true,
      jobName: AUDIT_RETENTION_JOB_NAME,
      runKey,
      status: 'SUCCEEDED',
      processed: total,
      attempts,
      resultCode: null,
      lastError: null,
    };
  } catch (error) {
    try {
      await auditClient.query('ROLLBACK');
    } catch {
      // ignore
    }
    if (lifecycleClient !== null && lifecycleOpen) {
      try {
        await lifecycleClient.query('ROLLBACK');
      } catch {
        // ignore
      }
    }
    if (lifecycleClient !== null) {
      lifecycleClient.release();
      lifecycleClient = null;
    }
    const failed = await recordFailedRun(
      options.lifecyclePool,
      AUDIT_RETENTION_JOB_NAME,
      runKey,
      options.workerId,
      now,
      error,
    );
    return { ...failed, attempts };
  } finally {
    if (lifecycleClient !== null) {
      try {
        if (lifecycleOpen) await lifecycleClient.query('ROLLBACK');
      } catch {
        // ignore
      }
      lifecycleClient.release();
    }
    auditClient.release();
  }
}
