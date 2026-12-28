// Daily retention purges (architecture section 9.1; PRD section 13 retention schedule).
//
// Runs as lifecycle_worker with the singleton job lock and a per-table transaction advisory lock.
// Every DELETE is a bounded batch: RETENTION_BATCH_SIZE rows per statement, at most
// RETENTION_MAX_BATCHES_PER_TABLE batches per table per run. The predicates mirror the schema
// guards so the worker never attempts a forbidden delete:
//   - privacy_requests: lifecycle_worker may delete only expired rows (guard SE133)
//   - erasure_jobs: lifecycle_worker may delete only COMPLETE rows acknowledged > 35 days ago
//     (guard SE131)
// The external journal object is removed by the hosting Object Lock lifecycle after 35 days;
// the filesystem journal store is the local development stand-in and keeps its objects.

import type { PoolClient, Pool } from 'pg';
import { jobRunKey, runJob, utcDateBucket, type RunJobResult } from './job-runner.js';

export const RETENTION_PURGE_JOB_NAME = 'retention-purge';
export const RETENTION_BATCH_SIZE = 500;
export const RETENTION_MAX_BATCHES_PER_TABLE = 20;

export interface RetentionRule {
  readonly table: string;
  readonly where: string;
}

export const RETENTION_RULES: readonly RetentionRule[] = [
  {
    table: 'sessions',
    where: `(revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')
         OR expires_at < now() - interval '30 days'`,
  },
  {
    table: 'trusted_devices',
    where: `(revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')
         OR expires_at < now() - interval '30 days'`,
  },
  {
    table: 'device_reset_requests',
    where: `status <> 'PENDING'
         AND COALESCE(completed_at, cancelled_at, expires_at) < now() - interval '30 days'`,
  },
  {
    table: 'recovery_code_attempts',
    where: `attempted_at < now() - interval '30 days'`,
  },
  {
    table: 'sign_in_attempt_buckets',
    where: `last_failed_at IS NOT NULL AND last_failed_at < now() - interval '30 minutes'`,
  },
  {
    table: 'auth_rate_limits',
    where: `window_start < now() - interval '30 days'`,
  },
  {
    table: 'idempotency_keys',
    where: `expires_at <= now()`,
  },
  {
    table: 'transaction_drafts',
    where: `updated_at < now() - interval '90 days'`,
  },
  {
    table: 'privacy_requests',
    where: `expires_at <= clock_timestamp()`,
  },
  {
    table: 'erasure_jobs',
    where: `state = 'COMPLETE' AND journal_acked_at < now() - interval '35 days'`,
  },
];

export function retentionTableLockKey(table: string): string {
  return `seer:job:${RETENTION_PURGE_JOB_NAME}:${table}`;
}

export function buildBoundedDeleteSql(table: string, where: string): string {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`invalid retention table name: ${table}`);
  return `WITH doomed AS (
            SELECT ctid FROM ${table} WHERE ${where} LIMIT $1
          )
          DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM doomed)`;
}

export function retentionPurgeRunKey(now: Date): string {
  return jobRunKey(RETENTION_PURGE_JOB_NAME, utcDateBucket(now));
}

export interface RetentionPurgeJobOptions {
  readonly pool: Pool;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
  readonly maxBatchesPerTable?: number;
}

export async function runRetentionPurgeTable(
  client: PoolClient,
  rule: RetentionRule,
  batchSize: number,
  maxBatches: number,
): Promise<number> {
  const lock = await client.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
    [retentionTableLockKey(rule.table)],
  );
  if (!lock.rows[0]?.acquired) return 0;

  const sql = buildBoundedDeleteSql(rule.table, rule.where);
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const result = await client.query(sql, [batchSize]);
    const count = result.rowCount ?? 0;
    deleted += count;
    if (count < batchSize) break;
  }
  return deleted;
}

export async function runRetentionPurgeJob(
  options: RetentionPurgeJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = retentionPurgeRunKey(now);
  const batchSize = options.batchSize ?? RETENTION_BATCH_SIZE;
  const maxBatches = options.maxBatchesPerTable ?? RETENTION_MAX_BATCHES_PER_TABLE;

  return runJob({
    pool: options.pool,
    jobName: RETENTION_PURGE_JOB_NAME,
    runKey,
    workerId: options.workerId,
    now,
    logger: options.logger ?? (() => undefined),
    work: async (client) => {
      let total = 0;
      for (const rule of RETENTION_RULES) {
        total += await runRetentionPurgeTable(client, rule, batchSize, maxBatches);
      }
      return { status: 'SUCCEEDED', processed: total };
    },
  });
}
