import type { AuthQueryExecutor, DeviceReset, DeviceResetStatus, IdentityRuntime, RequestMeta } from './auth.types.js';
import { toIso } from './dto.js';

export interface DeviceResetRow {
  id: string;
  user_id: string;
  device_id: string;
  status: DeviceResetStatus;
  created_at: Date;
  effective_at: Date;
  expires_at: Date;
}

const RESET_COLUMNS = 'id, user_id, device_id, status, created_at, effective_at, expires_at';

export function toDeviceResetDto(row: DeviceResetRow): DeviceReset {
  return {
    status: row.status,
    requestedAt: toIso(row.created_at),
    effectiveAt: toIso(row.effective_at),
    expiresAt: toIso(row.expires_at),
  };
}

// Latest request for the user (any status), locked for the caller's transaction so lazy expiry
// and transitions serialize with sign-in/recovery/other reset operations.
export async function selectLatestDeviceReset(
  client: AuthQueryExecutor,
  userId: string,
): Promise<DeviceResetRow | null> {
  const result = await client.query<DeviceResetRow>(
    `SELECT ${RESET_COLUMNS}
       FROM device_reset_requests
      WHERE user_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 1
      FOR UPDATE`,
    [userId],
  );
  return result.rows[0] ?? null;
}

export async function selectPendingDeviceReset(
  client: AuthQueryExecutor,
  userId: string,
): Promise<DeviceResetRow | null> {
  const result = await client.query<DeviceResetRow>(
    `SELECT ${RESET_COLUMNS}
       FROM device_reset_requests
      WHERE user_id = $1 AND status = 'PENDING'
      LIMIT 1
      FOR UPDATE`,
    [userId],
  );
  return result.rows[0] ?? null;
}

// Moves a PENDING request past expiresAt to EXPIRED and audits auth.device_reset.expire.
// The guard_device_reset trigger (SE117) remains the final backstop: it rejects the update
// unless the database clock is strictly past expires_at.
export async function markDeviceResetExpired(
  client: AuthQueryExecutor,
  runtime: IdentityRuntime,
  row: DeviceResetRow,
  meta: RequestMeta,
  actorId: string,
): Promise<DeviceResetRow> {
  const updated = await client.query<DeviceResetRow>(
    `UPDATE device_reset_requests
        SET status = 'EXPIRED'
      WHERE id = $1 AND user_id = $2 AND status = 'PENDING'
      RETURNING ${RESET_COLUMNS}`,
    [row.id, row.user_id],
  );
  const expired = updated.rows[0];
  if (expired === undefined) {
    return { ...row, status: 'EXPIRED' };
  }
  await runtime.auditWithinTx(client, {
    action: 'auth.device_reset.expire',
    targetType: 'device_reset_request',
    actorId,
    targetId: row.id,
    outcome: 'SUCCESS',
    requestId: meta.requestId,
    addressHash: runtime.addressHash(meta.address),
    metadata: { scope: 'device_reset' },
  });
  return expired;
}

// Lazy expiry on read: a PENDING row whose expires_at has passed becomes EXPIRED (audited) at
// the API clock. Non-PENDING rows and unexpired PENDING rows pass through untouched.
export async function expireDeviceResetIfDue(
  client: AuthQueryExecutor,
  runtime: IdentityRuntime,
  row: DeviceResetRow,
  nowMs: number,
  meta: RequestMeta,
  actorId: string,
): Promise<DeviceResetRow> {
  if (row.status !== 'PENDING') return row;
  if (row.expires_at.getTime() > nowMs) return row;
  return markDeviceResetExpired(client, runtime, row, meta, actorId);
}
