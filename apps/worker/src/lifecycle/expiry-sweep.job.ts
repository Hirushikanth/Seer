// Hourly session/device/reset expiry sweep (architecture section 9.1; M6 checklist).
//
// Hygiene only: the API's lazy expiry checks are the correctness guarantee, so this job revokes
// idle/absolute-expired sessions, expires stale trusted devices, and moves PENDING device reset
// requests past their expires_at to EXPIRED. Ruling from guard_device_reset (schema lines
// 1224-1225): the trigger restricts only the transition (PENDING -> EXPIRED and now() >
// expires_at, SE117); it does not restrict the acting role, and lifecycle_worker has UPDATE on
// device_reset_requests, so the sweep sets only status = 'EXPIRED'.
//
// Each statement is a bounded batch (EXPIRY_SWEEP_BATCH_SIZE) claimed with FOR UPDATE SKIP LOCKED
// so the API can complete a reset concurrently without blocking or racing. Each expiry writes its
// registered audit action (auth.session.expire, auth.trusted_device.revoke,
// auth.device_reset.expire) with actor NULL and only the allow-listed scope metadata key.

import type { Pool } from 'pg';
import { jobRunKey, runJob, utcHourBucket, type RunJobResult } from './job-runner.js';

export const EXPIRY_SWEEP_JOB_NAME = 'expiry-sweep';
export const EXPIRY_SWEEP_BATCH_SIZE = 500;

export function expirySweepRunKey(now: Date): string {
  return jobRunKey(EXPIRY_SWEEP_JOB_NAME, utcHourBucket(now));
}

export interface ExpirySweepJobOptions {
  readonly pool: Pool;
  readonly workerId: string;
  readonly now?: Date;
  readonly logger?: (message: string) => void;
  readonly batchSize?: number;
}

export interface ExpirySweepCounts {
  readonly sessions: number;
  readonly devices: number;
  readonly deviceResets: number;
}

export async function runExpirySweepJob(
  options: ExpirySweepJobOptions,
): Promise<RunJobResult> {
  const now = options.now ?? new Date();
  const runKey = expirySweepRunKey(now);
  const batchSize = options.batchSize ?? EXPIRY_SWEEP_BATCH_SIZE;

  return runJob({
    pool: options.pool,
    jobName: EXPIRY_SWEEP_JOB_NAME,
    runKey,
    workerId: options.workerId,
    now,
    logger: options.logger ?? (() => undefined),
    work: async (client) => {
      const sessions = await client.query(
        `WITH expired AS (
           UPDATE sessions
              SET revoked_at = now()
            WHERE ctid IN (
              SELECT ctid
                FROM sessions
               WHERE revoked_at IS NULL
                 AND (expires_at <= now() OR absolute_expires_at <= now())
               ORDER BY expires_at, id
               LIMIT $1
               FOR UPDATE SKIP LOCKED
            )
           RETURNING id
         )
         INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
         SELECT NULL, 'auth.session.expire', 'session', id, 'SUCCESS', '{"scope":"session"}'::jsonb
           FROM expired
`,
        [batchSize],
      );

      const devices = await client.query(
        `WITH expired AS (
           UPDATE trusted_devices
              SET revoked_at = now()
            WHERE ctid IN (
              SELECT ctid
                FROM trusted_devices
               WHERE revoked_at IS NULL
                 AND expires_at <= now()
               ORDER BY expires_at, id
               LIMIT $1
               FOR UPDATE SKIP LOCKED
            )
           RETURNING id
         )
         INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
         SELECT NULL, 'auth.trusted_device.revoke', 'trusted_device', id, 'SUCCESS',
                '{"scope":"device_expiry"}'::jsonb
           FROM expired
`,
        [batchSize],
      );

      const deviceResets = await client.query(
        `WITH expired AS (
           UPDATE device_reset_requests
              SET status = 'EXPIRED'
            WHERE ctid IN (
              SELECT ctid
                FROM device_reset_requests
               WHERE status = 'PENDING'
                 AND expires_at < now()
               ORDER BY expires_at, id
               LIMIT $1
               FOR UPDATE SKIP LOCKED
            )
           RETURNING id
         )
         INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
         SELECT NULL, 'auth.device_reset.expire', 'device_reset_request', id, 'SUCCESS',
                '{"scope":"device_reset"}'::jsonb
           FROM expired
`,
        [batchSize],
      );

      const counts: ExpirySweepCounts = {
        sessions: sessions.rowCount ?? 0,
        devices: devices.rowCount ?? 0,
        deviceResets: deviceResets.rowCount ?? 0,
      };
      return {
        status: 'SUCCEEDED',
        processed: counts.sessions + counts.devices + counts.deviceResets,
      };
    },
  });
}
