// Erasure journal writer (architecture section 8.2, 9.1; every 5 minutes).
//
// Claims JOURNAL_PENDING erasure jobs in id order with FOR UPDATE SKIP LOCKED, writes the
// deterministic journal object erasure/<userId>.json with conditional-create semantics through
// the JournalStore, and only after a durable receipt moves the job to JOURNALED with
// journal_written_at and journal_version (guard_erasure_job SE129/SE130). A failed write leaves
// the job pending, increments attempts, records last_error and backs off using the shared
// attempts-based rule. Because the journal payload/version derive deterministically from the
// job's immutable user id and requested_at, a retry after a crash between the journal write and
// the DB update is accepted as an identical-version retry.

import type { Pool } from 'pg';
import {
  ERASURE_BACKOFF_ELIGIBILITY_SQL,
  jobRunKey,
  runJob,
  utcHourBucket,
  type RunJobResult,
} from './job-runner.js';
import {
  JournalStoreError,
  journalEntryFor,
  type JournalStore,
} from './journal-store.js';

export const ERASURE_JOURNAL_JOB_NAME = 'erasure-journal';
export const ERASURE_JOURNAL_BATCH_SIZE = 50;

export function erasureJournalRunKey(now: Date): string {
  return jobRunKey(ERASURE_JOURNAL_JOB_NAME, utcHourBucket(now));
}

export interface ErasureJournalJobOptions {
  readonly pool: Pool;
  readonly journalStore: JournalStore;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
}

function journalWriteError(error: unknown): { code: string; message: string } {
  if (error instanceof JournalStoreError) {
    return { code: error.resultCode, message: `${error.code}: ${error.message}`.slice(0, 300) };
  }
  return {
    code: 'JOURNAL_WRITE_FAILED',
    message: error instanceof Error ? error.message.slice(0, 300) : 'journal write failed',
  };
}

export async function runErasureJournalJob(
  options: ErasureJournalJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = erasureJournalRunKey(now);
  const batchSize = options.batchSize ?? ERASURE_JOURNAL_BATCH_SIZE;

  return runJob({
    pool: options.pool,
    jobName: ERASURE_JOURNAL_JOB_NAME,
    runKey,
    workerId: options.workerId,
    now,
    logger: options.logger ?? (() => undefined),
    work: async (client) => {
      const claimed = await client.query<{
        user_id: string;
        requested_at: Date;
        attempts: number;
      }>(
        `SELECT user_id::text AS user_id, requested_at, attempts
           FROM erasure_jobs
          WHERE state = 'JOURNAL_PENDING'
            AND ${ERASURE_BACKOFF_ELIGIBILITY_SQL}
          ORDER BY updated_at, user_id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      let written = 0;
      const failureCodes = new Set<string>();
      for (const row of claimed.rows) {
        const entry = journalEntryFor(row.user_id, new Date(row.requested_at));
        try {
          const receipt = await options.journalStore.put(entry);
          if (receipt.version !== entry.version || receipt.userId !== entry.userId) {
            throw new JournalStoreError(
              'JOURNAL_INVALID',
              'journal receipt does not match the requested entry',
            );
          }
          await client.query(
            `UPDATE erasure_jobs
                SET state = 'JOURNALED',
                    journal_written_at = clock_timestamp(),
                    journal_version = $2,
                    last_error = NULL,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'JOURNAL_PENDING'`,
            [row.user_id, receipt.version],
          );
          written += 1;
        } catch (error) {
          const info = journalWriteError(error);
          failureCodes.add(info.code);
          await client.query(
            `UPDATE erasure_jobs
                SET attempts = attempts + 1,
                    last_error = $2,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'JOURNAL_PENDING'`,
            [row.user_id, `${info.code}: ${info.message}`.slice(0, 500)],
          );
        }
      }

      if (failureCodes.size > 0) {
        const codes = [...failureCodes].join(',').slice(0, 100);
        const failed = claimed.rows.length - written;
        return {
          status: 'FAILED',
          processed: written,
          resultCode: codes,
          lastError: `${failed} journal write(s) failed [${codes}]`,
        };
      }
      return { status: 'SUCCEEDED', processed: written };
    },
  });
}
