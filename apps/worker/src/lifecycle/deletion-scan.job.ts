// Hourly deletion scan (architecture section 8.1, 9.1; M6 checklist).
//
// Claims users whose 30-day deletion grace period has ended with FOR UPDATE SKIP LOCKED and
// inserts one JOURNAL_PENDING erasure job per user (primary key on user_id makes retries
// idempotent). lifecycle_worker may SELECT and row-lock users through its column-level UPDATE
// grant on the deletion fields, but guard_user (SE003) rejects any worker UPDATE of users.
// Cancellation under app_auth either commits first (clearing the fields, so the scan skips the
// row) or loses the row lock and then fails guard_user's current-clock check (SE004), so only one
// of "job created" and "deletion cancelled" can commit.

import type { Pool } from 'pg';
import {
  jobRunKey,
  runJob,
  utcHourBucket,
  type RunJobResult,
} from './job-runner.js';

export const DELETION_SCAN_JOB_NAME = 'deletion-scan';
export const DELETION_SCAN_BATCH_SIZE = 100;

export function deletionScanRunKey(now: Date): string {
  return jobRunKey(DELETION_SCAN_JOB_NAME, utcHourBucket(now));
}

export interface DeletionDueUser {
  readonly deletionRequestedAt: Date | null;
  readonly deletionEffectiveAt: Date | null;
}

// Pure re-check under the row lock: both deletion fields must still be set and the effective
// time must have passed.
export function isDeletionDue(user: DeletionDueUser, now: Date): boolean {
  return (
    user.deletionRequestedAt !== null &&
    user.deletionEffectiveAt !== null &&
    user.deletionEffectiveAt.getTime() <= now.getTime()
  );
}

export interface DeletionScanJobOptions {
  readonly pool: Pool;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
}

export async function runDeletionScanJob(
  options: DeletionScanJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = deletionScanRunKey(now);
  const batchSize = options.batchSize ?? DELETION_SCAN_BATCH_SIZE;

  return runJob({
    pool: options.pool,
    jobName: DELETION_SCAN_JOB_NAME,
    runKey,
    workerId: options.workerId,
    now,
    logger: options.logger ?? (() => undefined),
    work: async (client, context) => {
      const due = await client.query<{
        id: string;
        deletion_requested_at: Date | null;
        deletion_effective_at: Date | null;
      }>(
        `SELECT id::text AS id, deletion_requested_at, deletion_effective_at
           FROM users
          WHERE deletion_effective_at IS NOT NULL
            AND deletion_requested_at IS NOT NULL
            AND deletion_effective_at <= clock_timestamp()
          ORDER BY deletion_effective_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      let created = 0;
      for (const row of due.rows) {
        // Row is locked for the rest of this transaction; re-check the deletion fields in case a
        // concurrent cancellation committed before our lock was granted or cleared them.
        if (
          !isDeletionDue(
            {
              deletionRequestedAt: row.deletion_requested_at,
              deletionEffectiveAt: row.deletion_effective_at,
            },
            context.now,
          )
        ) {
          continue;
        }
        const inserted = await client.query<{ user_id: string }>(
          `INSERT INTO erasure_jobs (user_id, state, requested_at, attempts, updated_at)
           VALUES ($1::uuid, 'JOURNAL_PENDING', $2, 0, $2)
           ON CONFLICT (user_id) DO NOTHING
           RETURNING user_id::text AS user_id`,
          [row.id, context.now],
        );
        created += inserted.rowCount ?? 0;
      }

      return { status: 'SUCCEEDED', processed: created };
    },
  });
}
