import { Inject, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import {
  HashPermitExceededError,
  RECOVERY_CODE_COUNT,
  deriveCsrfToken,
  generateRecoveryCodes,
  hashCsrfToken,
  hashRecoveryCode,
  hashToken,
  newDeviceToken,
  newSessionToken,
} from '../crypto/index.js';
import { SeerError } from '../common/errors/index.js';
import { RATE_LIMIT_RULES } from '../ratelimit/index.js';
import type { AuditEventInput } from '../audit/index.js';
import {
  DEVICE_TTL_MS,
  IDENTITY_RUNTIME,
  REAUTH_WINDOW_MS,
  SESSION_IDLE_MS,
  UUID_PATTERN,
} from './auth.constants.js';
import type {
  AuthQueryExecutor,
  Device,
  DeviceList,
  IdentityRuntime,
  Reauth,
  RecoveryCodes,
  RequestMeta,
  Rotated,
  SessionContext,
  SessionItem,
  SessionList,
  SessionView,
} from './auth.types.js';
import {
  expireDeviceResetIfDue,
  selectLatestDeviceReset,
  toDeviceResetDto,
} from './device-reset-state.js';
import { toDeviceDto, toSessionItem, toUserDto } from './dto.js';
import {
  assertNewPassword,
  parseDeviceCreateBody,
  parsePasswordChangeBody,
  parsePasswordConfirmBody,
} from './validation.js';

interface JoinedSessionRow {
  id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  absolute_expires_at: Date;
  reauthenticated_at: Date | null;
  last_seen_at: Date;
  username: string;
  reporting_currency: string;
  time_zone: string;
  preferences: unknown;
  user_created_at: Date;
  deletion_requested_at: Date | null;
  deletion_effective_at: Date | null;
}

interface SessionListRow {
  id: string;
  created_at: Date;
  last_seen_at: Date;
  device_name: string | null;
}

interface DeviceRow {
  id: string;
  name: string;
  platform: string;
  last_used_at: Date;
  expires_at: Date;
  token_hash?: Buffer | string | null;
}

interface RevokedDeviceRow {
  id: string;
  token_hash: Buffer;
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
export class SessionService {
  constructor(
    @Inject(IDENTITY_RUNTIME) private readonly runtime: IdentityRuntime,
  ) {}

  private async bestEffortAudit(event: AuditEventInput): Promise<void> {
    try {
      await this.runtime.auditBestEffort(event);
    } catch {
      // Best-effort audit must never change the response.
    }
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

  private async verifyPassword(encodedHash: string, password: string): Promise<boolean> {
    try {
      return await this.runtime.verifyPassword(encodedHash, password);
    } catch (error) {
      if (error instanceof HashPermitExceededError) {
        throw SeerError.rateLimited(1);
      }
      throw error;
    }
  }

  private async consumeLimits(
    targets: readonly {
      readonly rule: (typeof RATE_LIMIT_RULES)[keyof typeof RATE_LIMIT_RULES];
      readonly subject: string;
    }[],
  ): Promise<void> {
    const decision = await this.runtime.rateLimit(targets);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }
  }

  private assertUuidOrNotFound(id: string): void {
    if (!UUID_PATTERN.test(id)) throw SeerError.fromCode('NOT_FOUND');
  }

  private async loadPasswordHash(userId: string): Promise<string> {
    const row = await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [userId],
      );
      return result.rows[0];
    });
    if (!row) throw SeerError.fromCode('UNAUTHENTICATED');
    return row.password_hash;
  }

  // Lazy session resolution under app_auth: missing/revoked/expired/absolute-expired rows are
  // rejected on read; a valid session updates last_seen_at and slides idle expiry (7 days, capped
  // at absolute_expires_at) in the same transaction.
  async resolveSession(rawToken: string | undefined): Promise<SessionContext> {
    if (rawToken === undefined || rawToken === '') {
      throw SeerError.fromCode('UNAUTHENTICATED');
    }
    const tokenHash = hashToken(rawToken);
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const nextIdleExpiry = new Date(nowMs + SESSION_IDLE_MS);

    const resolved = await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<JoinedSessionRow>(
        `SELECT s.id, s.user_id, s.created_at, s.expires_at, s.absolute_expires_at,
                s.reauthenticated_at, s.last_seen_at,
                u.username, u.reporting_currency, u.time_zone, u.preferences,
                u.created_at AS user_created_at,
                u.deletion_requested_at, u.deletion_effective_at
           FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1
            AND s.revoked_at IS NULL
            AND s.expires_at > $2
            AND s.absolute_expires_at > $2
          FOR UPDATE OF s`,
        [tokenHash, now],
      );
      const row = result.rows[0];
      if (!row) return null;

      if (
        (row.deletion_effective_at !== null &&
          row.deletion_effective_at.getTime() <= nowMs) ||
        row.deletion_requested_at !== null
      ) {
        throw SeerError.fromCode('PROFILE_SUSPENDED');
      }

      const updated = await client.query<{ expires_at: Date; last_seen_at: Date }>(
        `UPDATE sessions
            SET last_seen_at = $2, expires_at = LEAST($3, absolute_expires_at)
          WHERE id = $1
          RETURNING expires_at, last_seen_at`,
        [row.id, now, nextIdleExpiry],
      );
      const updateRow = updated.rows[0];
      return {
        row,
        expiresAt: updateRow?.expires_at ?? row.expires_at,
        lastSeenAt: updateRow?.last_seen_at ?? row.last_seen_at,
      };
    });

    if (resolved === null) {
      throw SeerError.fromCode('UNAUTHENTICATED');
    }

    const { row } = resolved;
    const csrfToken = deriveCsrfToken(this.runtime.config().sessionServerKey, rawToken);
    return {
      session: {
        id: row.id,
        userId: row.user_id,
        createdAt: row.created_at,
        expiresAt: resolved.expiresAt,
        absoluteExpiresAt: row.absolute_expires_at,
        reauthenticatedAt: row.reauthenticated_at,
        lastSeenAt: resolved.lastSeenAt,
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
      csrfToken,
    };
  }

  // GET /session returns the pending device-reset banner only while the user's latest request
  // is PENDING; a PENDING request past expiresAt is lazily marked EXPIRED (and audited) first.
  async getSessionView(context: SessionContext, meta: RequestMeta): Promise<SessionView> {
    const nowMs = this.runtime.now();
    const pendingDeviceReset = await this.runtime.withAuthTx(async (client) => {
      const latest = await selectLatestDeviceReset(client, context.session.userId);
      if (latest === null) return null;
      const current = await expireDeviceResetIfDue(
        client,
        this.runtime,
        latest,
        nowMs,
        meta,
        context.session.userId,
      );
      return current.status === 'PENDING' ? toDeviceResetDto(current) : null;
    });

    return {
      user: context.user,
      csrfToken: context.csrfToken,
      reauthenticatedUntil:
        context.session.reauthenticatedAt === null
          ? null
          : new Date(
              context.session.reauthenticatedAt.getTime() + REAUTH_WINDOW_MS,
            ).toISOString(),
      expiresAt: context.session.expiresAt.toISOString(),
      pendingDeviceReset,
    };
  }

  async logout(context: SessionContext, meta: RequestMeta): Promise<void> {
    const now = new Date(this.runtime.now());
    const addressHash = this.runtime.addressHash(meta.address);
    await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<{ id: string }>(
        `UPDATE sessions SET revoked_at = $2
          WHERE id = $1 AND user_id = $3 AND revoked_at IS NULL
          RETURNING id`,
        [context.session.id, now, context.session.userId],
      );
      if (result.rows.length > 0) {
        await this.runtime.auditWithinTx(client, {
          action: 'auth.signout',
          targetType: 'session',
          actorId: context.session.userId,
          targetId: context.session.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { scope: 'signout' },
        });
      }
    });
  }

  async listSessions(context: SessionContext): Promise<SessionList> {
    const now = new Date(this.runtime.now());
    const rows = await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<SessionListRow>(
        `SELECT s.id, s.created_at, s.last_seen_at, td.name AS device_name
           FROM sessions s
           LEFT JOIN trusted_devices td
             ON td.id = s.device_id AND td.user_id = s.user_id
          WHERE s.user_id = $1
            AND s.revoked_at IS NULL
            AND s.expires_at > $2
            AND s.absolute_expires_at > $2
          ORDER BY s.created_at DESC, s.id DESC`,
        [context.session.userId, now],
      );
      return result.rows;
    });
    const items: SessionItem[] = rows.map((row) =>
      toSessionItem(row, context.session.id),
    );
    return { items };
  }

  async revokeSession(
    context: SessionContext,
    sessionId: string,
    meta: RequestMeta,
  ): Promise<{ clearedCurrent: boolean }> {
    this.assertUuidOrNotFound(sessionId);
    const now = new Date(this.runtime.now());
    const addressHash = this.runtime.addressHash(meta.address);
    await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<{ id: string }>(
        `UPDATE sessions SET revoked_at = $3
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
            AND expires_at > $3 AND absolute_expires_at > $3
          RETURNING id`,
        [sessionId, context.session.userId, now],
      );
      if (result.rows.length === 0) throw SeerError.fromCode('NOT_FOUND');
      await this.runtime.auditWithinTx(client, {
        action: 'auth.session.revoke',
        targetType: 'session',
        actorId: context.session.userId,
        targetId: sessionId,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { scope: 'session' },
      });
    });
    return { clearedCurrent: sessionId === context.session.id };
  }

  async listDevices(context: SessionContext, deviceToken?: string): Promise<DeviceList> {
    const now = new Date(this.runtime.now());
    const rows = await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<DeviceRow>(
        `SELECT id, name, platform, token_hash, last_used_at, expires_at
           FROM trusted_devices
          WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2
          ORDER BY created_at DESC, id DESC`,
        [context.session.userId, now],
      );
      return result.rows;
    });
    const presentedHash =
      deviceToken !== undefined && deviceToken !== '' ? hashToken(deviceToken) : null;
    const items: Device[] = rows.map((row) => {
      let current = false;
      if (presentedHash !== null && row.token_hash !== undefined && row.token_hash !== null) {
        const stored = Buffer.from(row.token_hash);
        current =
          stored.length === presentedHash.length &&
          timingSafeEqual(stored, presentedHash);
      }
      return toDeviceDto(row, current);
    });
    return { items };
  }

  // POST /trusted-devices (Session + reauth): 32 random bytes, only the SHA-256 hash is stored
  // in trusted_devices.token_hash; the raw token is set as __Host-seer_device for 90 days.
  async createDevice(
    context: SessionContext,
    body: unknown,
    meta: RequestMeta,
  ): Promise<{ result: Device; deviceToken: string }> {
    const parsed = parseDeviceCreateBody(body);
    const deviceToken = newDeviceToken();
    const tokenHash = hashToken(deviceToken);
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const expiresAt = new Date(nowMs + DEVICE_TTL_MS);
    const addressHash = this.runtime.addressHash(meta.address);

    const row = await this.runtime.withAuthTx(async (client) => {
      const inserted = await client.query<{
        id: string;
        name: string;
        platform: string;
        last_used_at: Date;
        expires_at: Date;
      }>(
        `INSERT INTO trusted_devices
           (user_id, name, platform, token_hash, created_at, last_used_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $5, $6)
         RETURNING id, name, platform, last_used_at, expires_at`,
        [
          context.session.userId,
          parsed.name,
          parsed.platform,
          tokenHash,
          now,
          expiresAt,
        ],
      );
      const insertedRow = inserted.rows[0];
      if (insertedRow === undefined) throw new Error('trusted device insert returned no row');
      await this.runtime.auditWithinTx(client, {
        action: 'auth.trusted_device.create',
        targetType: 'trusted_device',
        actorId: context.session.userId,
        targetId: insertedRow.id,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { scope: 'trusted_device' },
      });
      return insertedRow;
    });

    return { result: toDeviceDto(row, true), deviceToken };
  }

  async revokeDevice(
    context: SessionContext,
    deviceId: string,
    deviceTokenCookie: string | undefined,
    meta: RequestMeta,
  ): Promise<{ clearedDeviceCookie: boolean }> {
    this.assertUuidOrNotFound(deviceId);
    const now = new Date(this.runtime.now());
    const addressHash = this.runtime.addressHash(meta.address);
    let revokedTokenHash: Buffer | null = null;
    await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<RevokedDeviceRow>(
        `UPDATE trusted_devices SET revoked_at = $3
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > $3
          RETURNING id, token_hash`,
        [deviceId, context.session.userId, now],
      );
      const row = result.rows[0];
      if (!row) throw SeerError.fromCode('NOT_FOUND');
      revokedTokenHash = Buffer.from(row.token_hash);
      await this.runtime.auditWithinTx(client, {
        action: 'auth.trusted_device.revoke',
        targetType: 'trusted_device',
        actorId: context.session.userId,
        targetId: deviceId,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { scope: 'trusted_device' },
      });
    });

    let clearedDeviceCookie = false;
    if (deviceTokenCookie !== undefined && deviceTokenCookie !== '' && revokedTokenHash !== null) {
      const presented = hashToken(deviceTokenCookie);
      const stored = revokedTokenHash as Buffer;
      clearedDeviceCookie =
        presented.length === stored.length && timingSafeEqual(presented, stored);
    }
    return { clearedDeviceCookie };
  }

  async reauth(
    context: SessionContext,
    body: unknown,
    meta: RequestMeta,
  ): Promise<{ result: Reauth; sessionToken: string }> {
    await this.consumeLimits([
      { rule: RATE_LIMIT_RULES.REAUTH_SESSION_15M, subject: context.session.id },
      {
        rule: RATE_LIMIT_RULES.SECURITY_CREDENTIAL_ADDRESS_HOUR,
        subject: meta.address,
      },
    ]);
    const parsed = parsePasswordConfirmBody(body);
    const addressHash = this.runtime.addressHash(meta.address);

    const passwordHash = await this.loadPasswordHash(context.session.userId);
    const ok = await this.verifyPassword(passwordHash, parsed.password);
    if (!ok) {
      await this.bestEffortAudit({
        action: 'auth.password.reauth.failure',
        targetType: 'session',
        actorId: context.session.userId,
        targetId: context.session.id,
        outcome: 'FAILURE',
        requestId: meta.requestId,
        addressHash,
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      });
      throw SeerError.fromCode('INVALID_CREDENTIALS');
    }

    const config = this.runtime.config();
    const sessionToken = newSessionToken();
    const csrfToken = deriveCsrfToken(config.sessionServerKey, sessionToken);
    const tokenHash = hashToken(sessionToken);
    const csrfTokenHash = hashCsrfToken(csrfToken);
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const nextIdleExpiry = new Date(nowMs + SESSION_IDLE_MS);

    await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<{ id: string; created_at: Date }>(
        `UPDATE sessions
            SET token_hash = $2,
                csrf_token_hash = $3,
                reauthenticated_at = $4,
                last_seen_at = $4,
                expires_at = LEAST($5, absolute_expires_at)
          WHERE id = $1 AND user_id = $6 AND revoked_at IS NULL
          RETURNING id, created_at`,
        [
          context.session.id,
          tokenHash,
          csrfTokenHash,
          now,
          nextIdleExpiry,
          context.session.userId,
        ],
      );
      if (result.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');
    });

    // The audit catalogue has no success event for reauthentication (only
    // auth.password.reauth.failure), so success writes no audit row.
    return {
      result: {
        csrfToken,
        reauthenticatedUntil: new Date(nowMs + REAUTH_WINDOW_MS).toISOString(),
      },
      sessionToken,
    };
  }

  async changePassword(
    context: SessionContext,
    body: unknown,
    meta: RequestMeta,
  ): Promise<{ result: Rotated; sessionToken: string }> {
    await this.consumeLimits([
      {
        rule: RATE_LIMIT_RULES.PASSWORD_CHANGE_SESSION_15M,
        subject: context.session.id,
      },
      {
        rule: RATE_LIMIT_RULES.SECURITY_CREDENTIAL_ADDRESS_HOUR,
        subject: meta.address,
      },
    ]);
    const parsed = parsePasswordChangeBody(body);
    const addressHash = this.runtime.addressHash(meta.address);

    const passwordHash = await this.loadPasswordHash(context.session.userId);
    const ok = await this.verifyPassword(passwordHash, parsed.currentPassword);
    if (!ok) throw SeerError.fromCode('INVALID_CREDENTIALS');

    const normalizedNewPassword = assertNewPassword(
      parsed.newPassword,
      context.user.username,
      'newPassword',
    );
    const newPasswordHash = await this.hashPassword(normalizedNewPassword);

    const config = this.runtime.config();
    const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const recoveryHashes = recoveryCodes.map((code) =>
      hashRecoveryCode(code, config.recoveryPepper),
    );
    const sessionToken = newSessionToken();
    const csrfToken = deriveCsrfToken(config.sessionServerKey, sessionToken);
    const tokenHash = hashToken(sessionToken);
    const csrfTokenHash = hashCsrfToken(csrfToken);
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const nextIdleExpiry = new Date(nowMs + SESSION_IDLE_MS);

    await this.runtime.withAuthTx(async (client) => {
      const updatedUser = await client.query<{ id: string }>(
        'UPDATE users SET password_hash = $2 WHERE id = $1 RETURNING id',
        [context.session.userId, newPasswordHash],
      );
      if (updatedUser.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

      await client.query(
        `UPDATE sessions SET revoked_at = $3
          WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [context.session.userId, context.session.id, now],
      );
      await client.query(
        `UPDATE trusted_devices SET revoked_at = $2
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [context.session.userId, now],
      );
      await client.query(
        `UPDATE recovery_codes SET revoked_at = $2
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
        [context.session.userId, now],
      );
      await insertRecoveryCodes(client, context.session.userId, recoveryHashes);

      const rotated = await client.query<{ id: string }>(
        `UPDATE sessions
            SET token_hash = $3,
                csrf_token_hash = $4,
                reauthenticated_at = $5,
                last_seen_at = $5,
                expires_at = LEAST($6, absolute_expires_at)
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
          RETURNING id`,
        [
          context.session.id,
          context.session.userId,
          tokenHash,
          csrfTokenHash,
          now,
          nextIdleExpiry,
        ],
      );
      if (rotated.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

      await this.runtime.auditWithinTx(client, {
        action: 'auth.password.change',
        targetType: 'user',
        actorId: context.session.userId,
        targetId: context.session.userId,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { scope: 'password_change' },
      });
    });

    return {
      result: { csrfToken, recoveryCodes },
      sessionToken,
    };
  }

  async regenerateRecoveryCodes(
    context: SessionContext,
    body: unknown,
    meta: RequestMeta,
  ): Promise<RecoveryCodes> {
    await this.consumeLimits([
      {
        rule: RATE_LIMIT_RULES.RECOVERY_REGEN_SESSION_15M,
        subject: context.session.id,
      },
      {
        rule: RATE_LIMIT_RULES.SECURITY_CREDENTIAL_ADDRESS_HOUR,
        subject: meta.address,
      },
    ]);
    const parsed = parsePasswordConfirmBody(body);
    const addressHash = this.runtime.addressHash(meta.address);

    const passwordHash = await this.loadPasswordHash(context.session.userId);
    const ok = await this.verifyPassword(passwordHash, parsed.password);
    if (!ok) throw SeerError.fromCode('INVALID_CREDENTIALS');

    const config = this.runtime.config();
    const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const recoveryHashes = recoveryCodes.map((code) =>
      hashRecoveryCode(code, config.recoveryPepper),
    );
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const nextIdleExpiry = new Date(nowMs + SESSION_IDLE_MS);

    await this.runtime.withAuthTx(async (client) => {
      const refreshed = await client.query<{ id: string }>(
        `UPDATE sessions
            SET reauthenticated_at = $3,
                last_seen_at = $3,
                expires_at = LEAST($4, absolute_expires_at)
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
          RETURNING id`,
        [context.session.id, context.session.userId, now, nextIdleExpiry],
      );
      if (refreshed.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

      await client.query(
        `UPDATE recovery_codes SET revoked_at = $2
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
        [context.session.userId, now],
      );
      await insertRecoveryCodes(client, context.session.userId, recoveryHashes);

      await this.runtime.auditWithinTx(client, {
        action: 'auth.recovery_code.regenerate',
        targetType: 'user',
        actorId: context.session.userId,
        targetId: context.session.userId,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { scope: 'recovery_codes' },
      });
    });

    return { recoveryCodes };
  }
}
