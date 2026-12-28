// Database eraser (architecture section 8.2, 9.1; every 5 minutes).
//
// Coordinates with the journal writer through the erasure_jobs row: candidate JOURNALED jobs are
// listed on the lifecycle_worker connection, then each is claimed FOR UPDATE SKIP LOCKED on the
// dedicated eraser connection and erased by erase_user_data(user_id) in ONE transaction under the
// eraser role. The function itself requires state JOURNALED (SE135), deletes every guarded child
// and the user, scrubs audit identity and marks the job DB_ERASED with erased_at (SE136 if that
// mark fails). The lifecycle_worker pool is NEVER used to call erase_user_data; it only updates
// attempts/last_error after a failed eraser transaction (the eraser role has no grant on those
// columns).

import type { Pool } from 'pg';
import {
  ERASURE_BACKOFF_ELIGIBILITY_SQL,
  describeJobError,
  jobRunKey,
  runJob,
  utcHourBucket,
  type RunJobResult,
} from './job-runner.js';

export const ERASURE_DB_JOB_NAME = 'erasure-db';
export const ERASURE_DB_BATCH_SIZE = 50;

export function erasureDbRunKey(now: Date): string {
  return jobRunKey(ERASURE_DB_JOB_NAME, utcHourBucket(now));
}

// Map eraser SQLSTATEs used by the state machine; other errors surface their pg code or fallback.
export function mapEraserError(error: unknown): { resultCode: string; message: string } {
  const info = describeJobError(error, 'ERASER_FAILED');
  if (info.resultCode === 'SE135') {
    return { resultCode: 'SE135', message: 'erasure job is not JOURNALED' };
  }
  if (info.resultCode === 'SE136') {
    return { resultCode: 'SE136', message: 'erasure job could not be marked DB_ERASED' };
  }
  return info;
}

export interface ErasureDbJobOptions {
  readonly pool: Pool;
  readonly eraserPool: Pool;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
}

export async function runErasureDbJob(
  options: ErasureDbJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = erasureDbRunKey(now);
  const batchSize = options.batchSize ?? ERASURE_DB_BATCH_SIZE;

  return runJob({
    pool: options.pool,
    jobName: ERASURE_DB_JOB_NAME,
    runKey,
    workerId: options.workerId,
    now,
    logger: options.logger ?? (() => undefined),
    work: async (lifecycleClient) => {
      const candidates = await lifecycleClient.query<{ user_id: string }>(
        `SELECT user_id::text AS user_id
           FROM erasure_jobs
          WHERE state = 'JOURNALED'
            AND ${ERASURE_BACKOFF_ELIGIBILITY_SQL}
          ORDER BY updated_at, user_id
          LIMIT $1`,
        [batchSize],
      );

      let erased = 0;
      let failed = 0;
      let skipped = 0;
      const failureCodes = new Set<string>();

      for (const row of candidates.rows) {
        let eraserClient;
        try {
          eraserClient = await options.eraserPool.connect();
        } catch (error) {
          const info = mapEraserError(error);
          failureCodes.add(info.resultCode);
          failed += 1;
          await lifecycleClient.query(
            `UPDATE erasure_jobs
                SET attempts = attempts + 1,
                    last_error = $2,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'JOURNALED'`,
            [row.user_id, `${info.resultCode}: ${info.message}`.slice(0, 500)],
          );
          continue;
        }

        try {
          await eraserClient.query('BEGIN');
          await eraserClient.query('SET LOCAL ROLE eraser');

          // Claim the JOURNALED row on the eraser connection itself. Holding this lock on the
          // lifecycle_worker connection would deadlock against erase_user_data's own FOR UPDATE.
          const claim = await eraserClient.query<{ user_id: string }>(
            `SELECT user_id::text AS user_id
               FROM erasure_jobs
              WHERE user_id = $1::uuid AND state = 'JOURNALED'
              FOR UPDATE SKIP LOCKED`,
            [row.user_id],
          );
          if (claim.rowCount === 0) {
            await eraserClient.query('ROLLBACK');
            skipped += 1;
            continue;
          }

          await eraserClient.query('SELECT erase_user_data($1::uuid)', [row.user_id]);
          await eraserClient.query('COMMIT');
          erased += 1;
        } catch (error) {
          try {
            await eraserClient.query('ROLLBACK');
          } catch {
            // connection may be unusable; pool discards it
          }
          const info = mapEraserError(error);
          failureCodes.add(info.resultCode);
          failed += 1;
          await lifecycleClient.query(
            `UPDATE erasure_jobs
                SET attempts = attempts + 1,
                    last_error = $2,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'JOURNALED'`,
            [row.user_id, `${info.resultCode}: ${info.message}`.slice(0, 500)],
          );
        } finally {
          eraserClient.release();
        }
      }

      if (failureCodes.size > 0) {
        const codes = [...failureCodes].join(',').slice(0, 100);
        return {
          status: 'FAILED',
          processed: erased,
          resultCode: codes,
          lastError: `${failed} erasure(s) failed [${codes}] (${skipped} claimed elsewhere)`,
        };
      }
      return { status: 'SUCCEEDED', processed: erased };
    },
  });
}
