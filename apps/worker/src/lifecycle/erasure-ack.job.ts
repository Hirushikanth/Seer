// Journal acknowledgement reconciler (architecture section 8.2, 9.1; every 15 minutes).
//
// Claims DB_ERASED jobs with FOR UPDATE SKIP LOCKED, reads the journal object back through the
// JournalStore and verifies the key (implied by lookup), version and payload (opaque user id and
// journal timestamp) against the job. Only then moves the job to COMPLETE with journal_acked_at
// and records privacy.erasure.complete (target_id NULL so no audit row references the erased user
// id after scrubbing). A read-back failure leaves the job DB_ERASED, increments attempts, records
// last_error and emits ops.job.failure for the runbook/alert spec (alert delivery itself is
// deferred to hosting).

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
  validateJournalEntry,
  type JournalEntry,
  type JournalStore,
} from './journal-store.js';

export const ERASURE_ACK_JOB_NAME = 'erasure-ack';
export const ERASURE_ACK_BATCH_SIZE = 50;

export type JournalVerificationCode =
  | 'JOURNAL_MISSING'
  | 'JOURNAL_READ_FAILED'
  | 'JOURNAL_INVALID'
  | 'JOURNAL_VERSION_MISMATCH'
  | 'JOURNAL_PAYLOAD_MISMATCH';

export type JournalVerification =
  | { readonly ok: true; readonly entry: JournalEntry }
  | { readonly ok: false; readonly code: JournalVerificationCode };

export interface AckJobReference {
  readonly userId: string;
  readonly requestedAt: Date;
  readonly journalVersion: string;
}

export function verifyJournalReadBack(
  rawEntry: unknown,
  job: AckJobReference,
): JournalVerification {
  if (rawEntry === null || rawEntry === undefined) {
    return { ok: false, code: 'JOURNAL_MISSING' };
  }
  let entry: JournalEntry;
  try {
    entry = validateJournalEntry(rawEntry);
  } catch {
    return { ok: false, code: 'JOURNAL_INVALID' };
  }
  if (entry.version !== job.journalVersion) {
    return { ok: false, code: 'JOURNAL_VERSION_MISMATCH' };
  }
  if (
    entry.userId !== job.userId ||
    entry.erasedAt !== job.requestedAt.toISOString()
  ) {
    return { ok: false, code: 'JOURNAL_PAYLOAD_MISMATCH' };
  }
  return { ok: true, entry };
}

export function erasureAckRunKey(now: Date): string {
  return jobRunKey(ERASURE_ACK_JOB_NAME, utcHourBucket(now));
}

export interface ErasureAckJobOptions {
  readonly pool: Pool;
  readonly journalStore: JournalStore;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
}

export async function runErasureAckJob(
  options: ErasureAckJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = erasureAckRunKey(now);
  const batchSize = options.batchSize ?? ERASURE_ACK_BATCH_SIZE;

  return runJob({
    pool: options.pool,
    jobName: ERASURE_ACK_JOB_NAME,
    runKey,
    workerId: options.workerId,
    now,
    logger: options.logger ?? (() => undefined),
    work: async (client) => {
      const claimed = await client.query<{
        user_id: string;
        requested_at: Date;
        journal_version: string;
        attempts: number;
      }>(
        `SELECT user_id::text AS user_id, requested_at, journal_version, attempts
           FROM erasure_jobs
          WHERE state = 'DB_ERASED'
            AND ${ERASURE_BACKOFF_ELIGIBILITY_SQL}
          ORDER BY updated_at, user_id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      let acknowledged = 0;
      const failureCodes = new Set<string>();
      for (const row of claimed.rows) {
        let rawEntry: unknown;
        let verification: JournalVerification;
        try {
          rawEntry = await options.journalStore.get(row.user_id);
          verification = verifyJournalReadBack(rawEntry, {
            userId: row.user_id,
            requestedAt: new Date(row.requested_at),
            journalVersion: row.journal_version,
          });
        } catch (error) {
          verification = {
            ok: false,
            code:
              error instanceof JournalStoreError && error.code === 'JOURNAL_INVALID'
                ? 'JOURNAL_INVALID'
                : 'JOURNAL_READ_FAILED',
          };
        }

        if (!verification.ok) {
          failureCodes.add(verification.code);
          await client.query(
            `UPDATE erasure_jobs
                SET attempts = attempts + 1,
                    last_error = $2,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'DB_ERASED'`,
            [row.user_id, verification.code],
          );
          continue;
        }

        await client.query(
          `UPDATE erasure_jobs
              SET state = 'COMPLETE',
                  journal_acked_at = clock_timestamp(),
                  last_error = NULL,
                  updated_at = clock_timestamp()
            WHERE user_id = $1::uuid AND state = 'DB_ERASED'`,
          [row.user_id],
        );
        await client.query(
          `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
           VALUES (NULL, 'privacy.erasure.complete', 'erasure_job', NULL, 'SUCCESS', $1::jsonb)`,
          [JSON.stringify({ scope: 'erasure' })],
        );
        acknowledged += 1;
      }

      if (failureCodes.size > 0) {
        const codes = [...failureCodes].join(',').slice(0, 100);
        const failed = claimed.rows.length - acknowledged;
        return {
          status: 'FAILED',
          processed: acknowledged,
          resultCode: codes,
          lastError: `${failed} journal acknowledgement(s) failed [${codes}]`,
        };
      }
      return { status: 'SUCCEEDED', processed: acknowledged };
    },
  });
}
