import { Inject, Injectable } from '@nestjs/common';
import {
  HashPermitExceededError,
  RECOVERY_CODE_COUNT,
  generateRecoveryCodes,
  hashRecoveryCode,
  hashToken,
} from '../crypto/index.js';
import { HOUR_MS } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import {
  DEVICE_RESET_WAIT_MS,
  DEVICE_RESET_WINDOW_MS,
  DEVICE_TTL_MS,
  IDENTITY_RUNTIME,
} from './auth.constants.js';
import { loadDeviceResetLimitConfig, type DeviceResetLimitConfig } from './auth-limits.js';
import type {
  AuthQueryExecutor,
  DeviceContext,
  DeviceReset,
  IdentityRuntime,
  RecoveryCodes,
  RequestMeta,
  SessionContext,
} from './auth.types.js';
import { withMappedDatabaseErrors } from './db-errors.js';
import {
  expireDeviceResetIfDue,
  markDeviceResetExpired,
  selectLatestDeviceReset,
  selectPendingDeviceReset,
  toDeviceResetDto,
  type DeviceResetRow,
} from './device-reset-state.js';
import { toUserDto } from './dto.js';
import { assertNewPassword, parseDeviceResetCompleteBody } from './validation.js';

// Rate-limit scopes for the device-reset request/completion matrix row
// (07-API-Contract.md section 6 "Device-reset request or completion: 5 per device and 20 per
// address | Rolling hour; 1-hour block on repeated failures"). Both buckets are consumed together
// by POST /auth/device-reset and POST /auth/device-reset/complete; keys are HMAC'd by
// RateLimitCounter over (scope, subject) so raw device ids and addresses are never stored.
export const DEVICE_RESET_DEVICE_SCOPE = 'auth.device_reset.device.hour';
export const DEVICE_RESET_ADDRESS_SCOPE = 'auth.device_reset.address.hour';

interface JoinedDeviceRow {
  id: string;
  user_id: string;
  name: string;
  platform: string;
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
  username: string;
  reporting_currency: string;
  time_zone: string;
  preferences: unknown;
  user_created_at: Date;
}

type GateOutcome =
  | { readonly kind: 'not_pending' }
  | { readonly kind: 'mismatch' }
  | { readonly kind: 'not_ready' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'ok'; readonly row: DeviceResetRow };

function gateError(kind: Exclude<GateOutcome['kind'], 'ok'>): SeerError {
  switch (kind) {
    case 'not_pending':
      return SeerError.fromCode('RESET_NOT_PENDING');
    case 'mismatch':
      return SeerError.fromCode('DEVICE_MISMATCH');
    case 'not_ready':
      return SeerError.fromCode('RESET_NOT_READY');
    case 'expired':
      return SeerError.fromCode('RESET_EXPIRED');
  }
}

async function insertRecoveryCodes(
  client: AuthQueryExecutor,
  userId: string,
  hashes: readonly Buffer[],
): Promise<void> {
  const values: unknown[] = [userId];
  const tuples: string[] = [];
  for (const hash of hashes) {
    values.push(hash);
    tuples.push(`($1, $${String(values.length)})`);
  }
  await client.query(
    `INSERT INTO recovery_codes (user_id, code_hash) VALUES ${tuples.join(', ')}`,
    values,
  );
}

@Injectable()
export class DeviceResetService {
  private readonly deviceRule: {
    readonly scope: string;
    readonly limit: number;
    readonly windowMs: number;
    readonly blockMs: number;
  };
  private readonly addressRule: {
    readonly scope: string;
    readonly limit: number;
    readonly windowMs: number;
    readonly blockMs: number;
  };

  constructor(@Inject(IDENTITY_RUNTIME) private readonly runtime: IdentityRuntime) {
    const limits: DeviceResetLimitConfig = loadDeviceResetLimitConfig();
    // Contract row: 5 per device and 20 per address, rolling hour, 1-hour block on repeated
    // failures. Rule limits come from the env-overridable module-local config.
    this.deviceRule = {
      scope: DEVICE_RESET_DEVICE_SCOPE,
      limit: limits.deviceLimit,
      windowMs: HOUR_MS,
      blockMs: HOUR_MS,
    };
    this.addressRule = {
      scope: DEVICE_RESET_ADDRESS_SCOPE,
      limit: limits.addressLimit,
      windowMs: HOUR_MS,
      blockMs: HOUR_MS,
    };
  }

  private async hashPassword(password: string): Promise<string> {
    try {
      return await this.runtime.hashPassword(password);
    } catch (error) {
      if (error instanceof HashPermitExceededError) {
        throw SeerError.rateLimited(1);
      }
      throw error;
    }
  }

  private async consumeLimits(deviceId: string, meta: RequestMeta): Promise<void> {
    const decision = await this.runtime.rateLimit([
      { rule: this.deviceRule, subject: deviceId },
      { rule: this.addressRule, subject: meta.address },
    ]);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }
  }

  // Device cookie resolution under app_auth: SHA-256 hash lookup against trusted_devices, only
  // non-revoked, non-expired rows, sliding last_used_at and expires_at (90 days unused, PRD
  // AUTH-6) in the same transaction. Exposes the device row and its user to device-auth routes.
  async resolveDevice(rawToken: string | undefined): Promise<DeviceContext> {
    if (rawToken === undefined || rawToken === '') {
      throw SeerError.fromCode('UNAUTHENTICATED');
    }
    const tokenHash = hashToken(rawToken);
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const nextExpiry = new Date(nowMs + DEVICE_TTL_MS);

    const joined = await withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx(async (client) => {
        const result = await client.query<JoinedDeviceRow>(
          `SELECT td.id, td.user_id, td.name, td.platform, td.created_at, td.last_used_at,
                  td.expires_at,
                  u.username, u.reporting_currency, u.time_zone, u.preferences,
                  u.created_at AS user_created_at
             FROM trusted_devices td
             JOIN users u ON u.id = td.user_id
            WHERE td.token_hash = $1
              AND td.revoked_at IS NULL
              AND td.expires_at > $2
            FOR UPDATE OF td`,
          [tokenHash, now],
        );
        const row = result.rows[0];
        if (row === undefined) return null;
        const touched = await client.query<{ last_used_at: Date; expires_at: Date }>(
          `UPDATE trusted_devices
              SET last_used_at = $2, expires_at = $3
            WHERE id = $1
          RETURNING last_used_at, expires_at`,
          [row.id, now, nextExpiry],
        );
        return {
          row,
          lastUsedAt: touched.rows[0]?.last_used_at ?? row.last_used_at,
          expiresAt: touched.rows[0]?.expires_at ?? row.expires_at,
        };
      }),
    );

    if (joined === null) throw SeerError.fromCode('UNAUTHENTICATED');
    const { row } = joined;
    return {
      device: {
        id: row.id,
        userId: row.user_id,
        name: row.name,
        platform: row.platform,
        createdAt: row.created_at,
        lastUsedAt: joined.lastUsedAt,
        expiresAt: joined.expiresAt,
      },
      user: toUserDto({
        id: row.user_id,
        username: row.username,
        reporting_currency: row.reporting_currency,
        time_zone: row.time_zone,
        preferences: row.preferences,
        created_at: row.user_created_at,
      }),
      rawToken,
    };
  }

  async requestReset(context: DeviceContext, meta: RequestMeta): Promise<DeviceReset> {
    await this.consumeLimits(context.device.id, meta);
    const userId = context.device.userId;
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const effectiveAt = new Date(nowMs + DEVICE_RESET_WAIT_MS);
    const expiresAt = new Date(effectiveAt.getTime() + DEVICE_RESET_WINDOW_MS);

    return withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx(async (client) => {
        const lockedUser = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 FOR UPDATE',
          [userId],
        );
        if (lockedUser.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

        const latest = await selectLatestDeviceReset(client, userId);
        if (latest !== null) {
          const current = await expireDeviceResetIfDue(
            client,
            this.runtime,
            latest,
            nowMs,
            meta,
            userId,
          );
          if (current.status === 'PENDING') {
            return toDeviceResetDto(current);
          }
        }

        const inserted = await client.query<DeviceResetRow>(
          `INSERT INTO device_reset_requests
             (user_id, device_id, status, created_at, effective_at, expires_at)
           VALUES ($1, $2, 'PENDING', $3, $4, $5)
           RETURNING id, user_id, device_id, status, created_at, effective_at, expires_at`,
          [userId, context.device.id, now, effectiveAt, expiresAt],
        );
        const created = inserted.rows[0];
        if (created === undefined) throw new Error('device reset insert returned no row');

        await this.runtime.auditWithinTx(client, {
          action: 'auth.device_reset.request',
          targetType: 'device_reset_request',
          actorId: userId,
          targetId: created.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash: this.runtime.addressHash(meta.address),
          metadata: { scope: 'device_reset' },
        });
        return toDeviceResetDto(created);
      }),
    );
  }

  async getReset(context: DeviceContext, meta: RequestMeta): Promise<DeviceReset> {
    const userId = context.device.userId;
    const nowMs = this.runtime.now();
    return withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx(async (client) => {
        const latest = await selectLatestDeviceReset(client, userId);
        if (latest === null) throw SeerError.fromCode('NOT_FOUND');
        const current = await expireDeviceResetIfDue(
          client,
          this.runtime,
          latest,
          nowMs,
          meta,
          userId,
        );
        return toDeviceResetDto(current);
      }),
    );
  }

  // Gate order per 07-API-Contract.md: no open request -> DEVICE_MISMATCH -> RESET_NOT_READY ->
  // RESET_EXPIRED (marking EXPIRED and auditing before returning). The guard trigger enforces
  // timing as a backstop (SE108/SE109) through withMappedDatabaseErrors.
  private async evaluateCompletionGate(
    client: AuthQueryExecutor,
    deviceId: string,
    userId: string,
    nowMs: number,
    meta: RequestMeta,
  ): Promise<GateOutcome> {
    const row = await selectPendingDeviceReset(client, userId);
    if (row === null) return { kind: 'not_pending' };
    if (row.device_id !== deviceId) return { kind: 'mismatch' };
    if (nowMs < row.effective_at.getTime()) return { kind: 'not_ready' };
    if (nowMs >= row.expires_at.getTime()) {
      await markDeviceResetExpired(client, this.runtime, row, meta, userId);
      return { kind: 'expired' };
    }
    return { kind: 'ok', row };
  }

  async completeReset(
    context: DeviceContext,
    body: unknown,
    meta: RequestMeta,
  ): Promise<RecoveryCodes> {
    await this.consumeLimits(context.device.id, meta);
    const parsed = parseDeviceResetCompleteBody(body);
    const userId = context.device.userId;
    const deviceId = context.device.id;

    // Fast-path gate check before policy/hash work so no-request, wrong-device, premature and
    // expired attempts fail in the contract's gate order without Argon2 work. Expiry is still
    // persisted+audited in its own transaction; the final transaction below re-checks every gate
    // under row locks.
    const pre = await withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx((client) =>
        this.evaluateCompletionGate(client, deviceId, userId, this.runtime.now(), meta),
      ),
    );
    if (pre.kind !== 'ok') throw gateError(pre.kind);

    const normalizedPassword = assertNewPassword(
      parsed.newPassword,
      context.user.username,
      'newPassword',
    );
    const newPasswordHash = await this.hashPassword(normalizedPassword);
    const config = this.runtime.config();
    const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const recoveryHashes = recoveryCodes.map((code) =>
      hashRecoveryCode(code, config.recoveryPepper),
    );

    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const addressHash = this.runtime.addressHash(meta.address);

    const outcome = await withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx(async (client) => {
        const lockedUser = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 FOR UPDATE',
          [userId],
        );
        if (lockedUser.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

        const gate = await this.evaluateCompletionGate(client, deviceId, userId, nowMs, meta);
        if (gate.kind !== 'ok') return gate;

        const updatedUser = await client.query<{ id: string }>(
          'UPDATE users SET password_hash = $2 WHERE id = $1 RETURNING id',
          [userId, newPasswordHash],
        );
        if (updatedUser.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

        const completed = await client.query<{ id: string }>(
          `UPDATE device_reset_requests
              SET status = 'COMPLETED', completed_at = $2
            WHERE id = $1 AND user_id = $3 AND status = 'PENDING'
            RETURNING id`,
          [gate.row.id, now, userId],
        );
        if (completed.rows.length === 0) throw SeerError.fromCode('RESET_NOT_PENDING');

        await client.query(
          'UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL',
          [userId, now],
        );
        await client.query(
          'UPDATE trusted_devices SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL',
          [userId, now],
        );
        await client.query(
          `UPDATE recovery_codes SET revoked_at = $2
            WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
          [userId, now],
        );
        await insertRecoveryCodes(client, userId, recoveryHashes);

        await this.runtime.auditWithinTx(client, {
          action: 'auth.device_reset.complete',
          targetType: 'device_reset_request',
          actorId: userId,
          targetId: gate.row.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { scope: 'device_reset' },
        });
        return { kind: 'ok' as const };
      }),
    );

    if (outcome.kind !== 'ok') throw gateError(outcome.kind);
    return { recoveryCodes };
  }

  // DELETE /device-reset (Session + reauth): cancels a PENDING request with reason
  // REAUTH_SESSION. The guard trigger enforces the calling session's created_at < request
  // created_at (SE112), non-revoked (SE113) and recent reauthentication (SE114) as backstops.
  async cancelWithSession(context: SessionContext, meta: RequestMeta): Promise<void> {
    const now = new Date(this.runtime.now());
    const userId = context.session.userId;
    const addressHash = this.runtime.addressHash(meta.address);
    await withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx(async (client) => {
        const lockedUser = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 FOR UPDATE',
          [userId],
        );
        if (lockedUser.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

        const cancelled = await client.query<{ id: string }>(
          `UPDATE device_reset_requests
              SET status = 'CANCELLED',
                  cancelled_at = $2,
                  cancel_reason = 'REAUTH_SESSION',
                  cancelled_by_session_id = $3
            WHERE user_id = $1 AND status = 'PENDING'
            RETURNING id`,
          [userId, now, context.session.id],
        );
        const row = cancelled.rows[0];
        if (row === undefined) throw SeerError.fromCode('RESET_NOT_PENDING');

        await this.runtime.auditWithinTx(client, {
          action: 'auth.device_reset.cancel',
          targetType: 'device_reset_request',
          actorId: userId,
          targetId: row.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { reason_code: 'REAUTH_SESSION', scope: 'device_reset' },
        });
      }),
    );
  }
}
