import { hashRecoveryCode, hashToken, RECOVERY_CODE_COUNT } from '../crypto/index.js';
import { HOUR_MS } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import {
  FakeIdentityRuntime,
  makeSessionContext,
  requestMeta,
  testConfig,
  type QueryHandler,
} from '../../test/unit/identity-fakes.js';
import {
  DEVICE_RESET_ADDRESS_SCOPE,
  DEVICE_RESET_DEVICE_SCOPE,
  DeviceResetService,
} from './device-reset.service.js';
import { DEVICE_RESET_WAIT_MS, DEVICE_RESET_WINDOW_MS } from './auth.constants.js';
import type { AuthQueryExecutor, DeviceContext } from './auth.types.js';

const CONFIG = testConfig();
const USER_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_DEVICE_ID = '55555555-5555-4555-8555-555555555555';
const RESET_ID = '66666666-6666-4666-8666-666666666666';
const SECOND_RESET_ID = '77777777-7777-4777-8777-777777777777';
const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const STRONG_PASSWORD = 'quiet river lantern meadow 4821';

async function expectSeerError(promise: Promise<unknown>): Promise<SeerError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    return error as SeerError;
  }
  throw new Error('expected SeerError');
}

function makeDeviceContext(overrides: Partial<DeviceContext> = {}): DeviceContext {
  const now = new Date(Date.UTC(2026, 5, 1, 12, 0, 0));
  return {
    device: {
      id: DEVICE_ID,
      userId: USER_ID,
      name: 'Phone',
      platform: 'iOS',
      createdAt: now,
      lastUsedAt: now,
      expiresAt: new Date(now.getTime() + 90 * 86_400_000),
      ...overrides.device,
    },
    user: {
      id: USER_ID,
      username: 'Alice_1',
      reportingCurrency: 'LKR',
      timeZone: 'UTC',
      preferences: {},
      createdAt: now.toISOString(),
      ...overrides.user,
    },
    rawToken: 'device-raw-token',
    ...overrides,
  };
}

describe('DeviceResetService', () => {
  describe('resolveDevice', () => {
    it('rejects a missing device token with 401 before touching the database', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new DeviceResetService(runtime);
      const error = await expectSeerError(service.resolveDevice(undefined));
      expect(error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      expect(runtime.txCount).toBe(0);
      const empty = await expectSeerError(service.resolveDevice(''));
      expect(empty.code).toBe('UNAUTHENTICATED');
    });

    it('hashes the cookie, filters revoked/expired rows, slides last_used_at + expires_at and exposes device + user', async () => {
      const token = 'device-cookie-token';
      const now = Date.UTC(2026, 5, 1, 12, 0, 0);
      const slidExpiry = new Date(now + 90 * 86_400_000);
      const runtime = new FakeIdentityRuntime((text, values) => {
        if (text.includes('FROM trusted_devices td')) {
          expect(Buffer.from(values[0] as Buffer).equals(hashToken(token))).toBe(true);
          expect((values[1] as Date).getTime()).toBe(now);
          return {
            rows: [
              {
                id: DEVICE_ID,
                user_id: USER_ID,
                name: 'Phone',
                platform: 'iOS',
                created_at: new Date(now - 1_000),
                last_used_at: new Date(now - 5_000),
                expires_at: new Date(now + 86_400_000),
                username: 'Alice_1',
                reporting_currency: 'LKR',
                time_zone: 'UTC',
                preferences: {},
                user_created_at: new Date(now - 10_000),
              },
            ],
          };
        }
        if (text.startsWith('UPDATE trusted_devices')) {
          return {
            rows: [{ last_used_at: new Date(now), expires_at: slidExpiry }],
          };
        }
        return undefined;
      });
      runtime.nowValue = now;
      const service = new DeviceResetService(runtime);
      const context = await service.resolveDevice(token);
      const select = runtime.queries.find((q) => q.text.includes('FROM trusted_devices td'));
      expect(select?.text).toContain('td.revoked_at IS NULL');
      expect(select?.text).toContain('td.expires_at > $2');
      expect(context.device).toMatchObject({
        id: DEVICE_ID,
        userId: USER_ID,
        name: 'Phone',
        platform: 'iOS',
      });
      expect(context.device.lastUsedAt.getTime()).toBe(now);
      expect(context.device.expiresAt.getTime()).toBe(slidExpiry.getTime());
      expect(context.user).toMatchObject({ id: USER_ID, username: 'Alice_1' });
      expect(context.rawToken).toBe(token);
      const update = runtime.queries.find((q) =>
        q.text.startsWith('UPDATE trusted_devices'),
      );
      expect(update?.text).toContain('SET last_used_at = $2, expires_at = $3');
      expect(update?.text).toContain('WHERE id = $1');
      expect(update?.values).toEqual([DEVICE_ID, new Date(now), slidExpiry]);
    });

    it('rejects an unknown, revoked or expired device token with 401 without writing', async () => {
      const runtime = new FakeIdentityRuntime(() => undefined);
      const service = new DeviceResetService(runtime);
      const error = await expectSeerError(service.resolveDevice('nope'));
      expect(error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      expect(runtime.queries.some((q) => q.text.startsWith('UPDATE trusted_devices'))).toBe(false);
    });
  });

  describe('requestReset', () => {
    function requestHandler(state: {
      latest?: Record<string, unknown> | null;
      expiredUpdate?: boolean;
      insertRow?: Record<string, unknown>;
      insertError?: unknown;
    }): QueryHandler {
      return (text, values) => {
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: USER_ID }] };
        if (text.startsWith('SELECT id, user_id, device_id, status')) {
          return { rows: state.latest ? [state.latest] : [] };
        }
        if (text.includes("SET status = 'EXPIRED'")) {
          state.expiredUpdate = true;
          return { rows: [{ ...(state.latest as object), status: 'EXPIRED' }] };
        }
        if (text.startsWith('INSERT INTO device_reset_requests')) {
          if (state.insertError !== undefined) throw state.insertError;
          return {
            rows: [
              state.insertRow ?? {
                id: state.latest ? SECOND_RESET_ID : RESET_ID,
                user_id: USER_ID,
                device_id: DEVICE_ID,
                status: 'PENDING',
                created_at: values[2],
                effective_at: values[3],
                expires_at: values[4],
              },
            ],
          };
        }
        return undefined;
      };
    }

    it('consumes both device and address hourly buckets with 1-hour blocks before any write', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.rateLimitDecision = { allowed: false, retryAfterSeconds: 1800, remaining: 0 };
      const service = new DeviceResetService(runtime);
      const error = await expectSeerError(
        service.requestReset(makeDeviceContext(), requestMeta()),
      );
      expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 1800 });
      expect(runtime.rateLimitTargets).toHaveLength(1);
      expect(runtime.rateLimitTargets[0]).toEqual([
        {
          rule: {
            scope: DEVICE_RESET_DEVICE_SCOPE,
            limit: 5,
            windowMs: HOUR_MS,
            blockMs: HOUR_MS,
          },
          subject: DEVICE_ID,
        },
        {
          rule: {
            scope: DEVICE_RESET_ADDRESS_SCOPE,
            limit: 20,
            windowMs: HOUR_MS,
            blockMs: HOUR_MS,
          },
          subject: '203.0.113.7',
        },
      ]);
      expect(runtime.txCount).toBe(0);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('creates a PENDING request with effectiveAt = now + 48h and expiresAt = effectiveAt + 7d', async () => {
      const runtime = new FakeIdentityRuntime(requestHandler({}));
      const service = new DeviceResetService(runtime);
      const meta = requestMeta();
      const result = await service.requestReset(makeDeviceContext(), meta);
      const now = runtime.nowValue;
      const effective = now + DEVICE_RESET_WAIT_MS;
      const expires = effective + DEVICE_RESET_WINDOW_MS;
      expect(result).toEqual({
        status: 'PENDING',
        requestedAt: new Date(now).toISOString(),
        effectiveAt: new Date(effective).toISOString(),
        expiresAt: new Date(expires).toISOString(),
      });
      const insert = runtime.queries.find((q) =>
        q.text.startsWith('INSERT INTO device_reset_requests'),
      );
      expect(insert?.values).toEqual([
        USER_ID,
        DEVICE_ID,
        new Date(now),
        new Date(effective),
        new Date(expires),
      ]);
      expect(effective - now).toBe(48 * HOUR_MS);
      expect(expires - effective).toBe(7 * 1440 * 60_000);
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.device_reset.request',
          targetType: 'device_reset_request',
          actorId: USER_ID,
          targetId: RESET_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { scope: 'device_reset' },
        }),
      ]);
    });

    it('returns the existing PENDING request unchanged with no insert and no audit', async () => {
      const requested = new Date(Date.UTC(2026, 5, 1, 10, 0, 0));
      const effective = new Date(requested.getTime() + DEVICE_RESET_WAIT_MS);
      const expires = new Date(effective.getTime() + DEVICE_RESET_WINDOW_MS);
      const runtime = new FakeIdentityRuntime(
        requestHandler({
          latest: {
            id: RESET_ID,
            user_id: USER_ID,
            device_id: OTHER_DEVICE_ID,
            status: 'PENDING',
            created_at: requested,
            effective_at: effective,
            expires_at: expires,
          },
        }),
      );
      const service = new DeviceResetService(runtime);
      const result = await service.requestReset(makeDeviceContext(), requestMeta());
      expect(result).toEqual({
        status: 'PENDING',
        requestedAt: requested.toISOString(),
        effectiveAt: effective.toISOString(),
        expiresAt: expires.toISOString(),
      });
      expect(runtime.queries.some((q) => q.text.startsWith('INSERT INTO device_reset_requests'))).toBe(
        false,
      );
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('marks an expired PENDING request EXPIRED (audited) before creating a new one', async () => {
      const requested = new Date(Date.UTC(2026, 4, 1, 10, 0, 0));
      const effective = new Date(requested.getTime() + DEVICE_RESET_WAIT_MS);
      const expires = new Date(effective.getTime() + DEVICE_RESET_WINDOW_MS);
      const runtime = new FakeIdentityRuntime(
        requestHandler({
          latest: {
            id: RESET_ID,
            user_id: USER_ID,
            device_id: OTHER_DEVICE_ID,
            status: 'PENDING',
            created_at: requested,
            effective_at: effective,
            expires_at: expires,
          },
        }),
      );
      const service = new DeviceResetService(runtime);
      const result = await service.requestReset(makeDeviceContext(), requestMeta());
      expect(result.status).toBe('PENDING');
      const expire = runtime.queries.find((q) => q.text.includes("SET status = 'EXPIRED'"));
      expect(expire?.values).toEqual([RESET_ID, USER_ID]);
      expect(runtime.auditWithinTxEvents.map((event) => event.action)).toEqual([
        'auth.device_reset.expire',
        'auth.device_reset.request',
      ]);
      expect(runtime.auditWithinTxEvents[0]).toMatchObject({
        targetType: 'device_reset_request',
        actorId: USER_ID,
        targetId: RESET_ID,
        metadata: { scope: 'device_reset' },
      });
      expect(runtime.auditWithinTxEvents[1]).toMatchObject({ targetId: SECOND_RESET_ID });
    });

    it('maps the one_open_device_reset unique race to 409 RESET_ALREADY_PENDING and SE106 to 404', async () => {
      const raceRuntime = new FakeIdentityRuntime(
        requestHandler({ insertError: { code: '23505', constraint: 'one_open_device_reset' } }),
      );
      const raceError = await expectSeerError(
        new DeviceResetService(raceRuntime).requestReset(makeDeviceContext(), requestMeta()),
      );
      expect(raceError).toMatchObject({ status: 409, code: 'RESET_ALREADY_PENDING' });

      const triggerRuntime = new FakeIdentityRuntime(
        requestHandler({ insertError: { code: 'SE106' } }),
      );
      const triggerError = await expectSeerError(
        new DeviceResetService(triggerRuntime).requestReset(makeDeviceContext(), requestMeta()),
      );
      expect(triggerError).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    });
  });

  describe('getReset', () => {
    it('returns 404 NOT_FOUND when the user has no request', async () => {
      const runtime = new FakeIdentityRuntime(() => undefined);
      const error = await expectSeerError(
        new DeviceResetService(runtime).getReset(makeDeviceContext(), requestMeta()),
      );
      expect(error).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    });

    it('returns the latest request and lazy-expires a pending one past expiry', async () => {
      const requested = new Date(Date.UTC(2026, 4, 1, 10, 0, 0));
      const effective = new Date(requested.getTime() + DEVICE_RESET_WAIT_MS);
      const expires = new Date(effective.getTime() + DEVICE_RESET_WINDOW_MS);
      let status = 'PENDING';
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.startsWith('SELECT id, user_id, device_id, status')) {
          return {
            rows: [
              {
                id: RESET_ID,
                user_id: USER_ID,
                device_id: DEVICE_ID,
                status,
                created_at: requested,
                effective_at: effective,
                expires_at: expires,
              },
            ],
          };
        }
        if (text.includes("SET status = 'EXPIRED'")) {
          status = 'EXPIRED';
          return {
            rows: [
              {
                id: RESET_ID,
                user_id: USER_ID,
                device_id: DEVICE_ID,
                status: 'EXPIRED',
                created_at: requested,
                effective_at: effective,
                expires_at: expires,
              },
            ],
          };
        }
        return undefined;
      });
      const service = new DeviceResetService(runtime);
      const result = await service.getReset(makeDeviceContext(), requestMeta());
      expect(result.status).toBe('EXPIRED');
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.device_reset.expire',
          targetId: RESET_ID,
          actorId: USER_ID,
        }),
      ]);
    });

    it('returns a closed request as-is without expiry writes', async () => {
      const requested = new Date(Date.UTC(2026, 4, 1, 10, 0, 0));
      const effective = new Date(requested.getTime() + DEVICE_RESET_WAIT_MS);
      const expires = new Date(effective.getTime() + DEVICE_RESET_WINDOW_MS);
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.startsWith('SELECT id, user_id, device_id, status')) {
          return {
            rows: [
              {
                id: RESET_ID,
                user_id: USER_ID,
                device_id: DEVICE_ID,
                status: 'COMPLETED',
                created_at: requested,
                effective_at: effective,
                expires_at: expires,
              },
            ],
          };
        }
        return undefined;
      });
      const result = await new DeviceResetService(runtime).getReset(
        makeDeviceContext(),
        requestMeta(),
      );
      expect(result.status).toBe('COMPLETED');
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });
  });

  describe('completeReset', () => {
    const base = Date.UTC(2026, 5, 1, 12, 0, 0);

    function resetRow(
      overrides: Partial<{
        device_id: string;
        status: 'PENDING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';
        created_at: Date;
        effective_at: Date;
        expires_at: Date;
      }> = {},
    ): Record<string, unknown> {
      const created = overrides.created_at ?? new Date(base - 49 * 3_600_000);
      const effective =
        overrides.effective_at ?? new Date(created.getTime() + DEVICE_RESET_WAIT_MS);
      const expires = overrides.expires_at ?? new Date(effective.getTime() + DEVICE_RESET_WINDOW_MS);
      return {
        id: RESET_ID,
        user_id: USER_ID,
        device_id: overrides.device_id ?? DEVICE_ID,
        status: overrides.status ?? 'PENDING',
        created_at: created,
        effective_at: effective,
        expires_at: expires,
      };
    }

    function completeHandler(state: {
      row?: Record<string, unknown> | null;
      updateError?: unknown;
      updateRows?: boolean;
    }): QueryHandler {
      return (text, values, tx) => {
        if (text.startsWith('SELECT id, user_id, device_id, status')) {
          return { rows: state.row ? [state.row] : [] };
        }
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: USER_ID }] };
        if (text.includes("SET status = 'EXPIRED'")) {
          return { rows: [{ ...(state.row as object), status: 'EXPIRED' }] };
        }
        if (text.startsWith('UPDATE users SET password_hash')) {
          return { rows: [{ id: USER_ID }] };
        }
        if (
          text.startsWith('UPDATE device_reset_requests') &&
          text.includes("SET status = 'COMPLETED'")
        ) {
          if (state.updateError !== undefined) throw state.updateError;
          return { rows: state.updateRows === false ? [] : [{ id: RESET_ID }] };
        }
        if (text.startsWith('UPDATE sessions')) return { rows: [] };
        if (text.startsWith('UPDATE trusted_devices')) return { rows: [] };
        if (text.startsWith('UPDATE recovery_codes')) return { rows: [] };
        if (text.startsWith('INSERT INTO recovery_codes')) return { rows: [] };
        void tx;
        void values;
        return undefined;
      };
    }

    it('gates in order: no open request -> 409 RESET_NOT_PENDING with no password work', async () => {
      const runtime = new FakeIdentityRuntime(completeHandler({ row: null }));
      const service = new DeviceResetService(runtime);
      for (const body of [{ newPassword: STRONG_PASSWORD }, { newPassword: 'short' }]) {
        const error = await expectSeerError(
          service.completeReset(makeDeviceContext(), body, requestMeta()),
        );
        expect(error).toMatchObject({ status: 409, code: 'RESET_NOT_PENDING' });
      }
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('checks DEVICE_MISMATCH before timing and never hashes or writes', async () => {
      const runtime = new FakeIdentityRuntime(
        completeHandler({
          row: resetRow({
            device_id: OTHER_DEVICE_ID,
            created_at: new Date(base - 10 * 86_400_000), // also long past expiry
          }),
        }),
      );
      const error = await expectSeerError(
        new DeviceResetService(runtime).completeReset(
          makeDeviceContext(),
          { newPassword: STRONG_PASSWORD },
          requestMeta(),
        ),
      );
      expect(error).toMatchObject({ status: 403, code: 'DEVICE_MISMATCH' });
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.queries.some((q) => q.text.includes("SET status = 'EXPIRED'"))).toBe(false);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('returns 409 RESET_NOT_READY before effectiveAt without hashing or writing', async () => {
      const runtime = new FakeIdentityRuntime(
        completeHandler({ row: resetRow({ created_at: new Date(base - 3_600_000) }) }),
      );
      const error = await expectSeerError(
        new DeviceResetService(runtime).completeReset(
          makeDeviceContext(),
          { newPassword: STRONG_PASSWORD },
          requestMeta(),
        ),
      );
      expect(error).toMatchObject({ status: 409, code: 'RESET_NOT_READY' });
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.queries.some((q) => q.text.startsWith('UPDATE users'))).toBe(false);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('marks an expired request EXPIRED, audits auth.device_reset.expire and returns 409 RESET_EXPIRED', async () => {
      const runtime = new FakeIdentityRuntime(
        completeHandler({ row: resetRow({ created_at: new Date(base - 10 * 86_400_000) }) }),
      );
      const meta = requestMeta();
      const error = await expectSeerError(
        new DeviceResetService(runtime).completeReset(
          makeDeviceContext(),
          { newPassword: STRONG_PASSWORD },
          meta,
        ),
      );
      expect(error).toMatchObject({ status: 409, code: 'RESET_EXPIRED' });
      expect(runtime.queries.some((q) => q.text.includes("SET status = 'EXPIRED'"))).toBe(true);
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.device_reset.expire',
          targetId: RESET_ID,
          actorId: USER_ID,
          requestId: meta.requestId,
        }),
      ]);
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.queries.some((q) => q.text.startsWith('UPDATE users'))).toBe(false);
    });

    it('validates the new password rule on field newPassword without hashing', async () => {
      const runtime = new FakeIdentityRuntime(completeHandler({ row: resetRow() }));
      const service = new DeviceResetService(runtime);
      const cases: Array<[string, string]> = [
        ['too-short', 'PASSWORD_TOO_SHORT'],
        ['x'.repeat(65), 'PASSWORD_TOO_LONG'],
        ['include alice_1 inside this long password', 'PASSWORD_CONTAINS_USERNAME'],
        ['password12345678', 'PASSWORD_TOO_COMMON'],
      ];
      for (const [password, code] of cases) {
        const error = await expectSeerError(
          service.completeReset(makeDeviceContext(), { newPassword: password }, requestMeta()),
        );
        expect(error.status).toBe(422);
        expect(error.code).toBe('VALIDATION_FAILED');
        expect(error.fields?.[0]).toMatchObject({ path: 'newPassword', code });
        expect(JSON.stringify(error.fields)).not.toContain(password);
      }
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('completes atomically: updates password/request, revokes sessions/devices/codes, reissues codes and audits', async () => {
      const runtime = new FakeIdentityRuntime(completeHandler({ row: resetRow() }));
      const service = new DeviceResetService(runtime);
      const meta = requestMeta();
      const decomposed = 'cafe\u0301 quiet river lantern 42';

      const result = await service.completeReset(
        makeDeviceContext(),
        { newPassword: decomposed },
        meta,
      );

      expect(result.recoveryCodes).toHaveLength(RECOVERY_CODE_COUNT);
      expect(new Set(result.recoveryCodes).size).toBe(RECOVERY_CODE_COUNT);
      expect(runtime.hashCalls).toEqual([decomposed.normalize('NFC')]);

      const passwordUpdate = runtime.queries.find((q) =>
        q.text.startsWith('UPDATE users SET password_hash'),
      );
      expect(passwordUpdate?.values).toEqual([
        USER_ID,
        `fake-hash:${decomposed.normalize('NFC')}`,
      ]);
      const completeUpdate = runtime.queries.find((q) =>
        q.text.includes("SET status = 'COMPLETED'"),
      );
      expect(completeUpdate?.text).toContain('completed_at = $2');
      expect(completeUpdate?.values[0]).toBe(RESET_ID);
      expect(completeUpdate?.values[1]).toBeInstanceOf(Date);
      expect(completeUpdate?.values[2]).toBe(USER_ID);

      for (const table of ['sessions', 'trusted_devices', 'recovery_codes']) {
        const revoke = runtime.queries.find((q) =>
          q.text.startsWith(`UPDATE ${table} SET revoked_at`),
        );
        expect(revoke).toBeDefined();
        expect(revoke?.text).toContain('WHERE user_id = $1 AND revoked_at IS NULL');
        expect(revoke?.values[0]).toBe(USER_ID);
        expect((revoke?.values[1] as Date).getTime()).toBe(runtime.nowValue);
      }

      const insert = runtime.queries.find((q) => q.text.startsWith('INSERT INTO recovery_codes'));
      expect(insert?.values[0]).toBe(USER_ID);
      expect(insert?.values).toHaveLength(RECOVERY_CODE_COUNT + 1);
      const expectedFirst = hashRecoveryCode(
        result.recoveryCodes[0] as string,
        CONFIG.recoveryPepper,
      );
      expect(Buffer.from(insert?.values[1] as Buffer).equals(expectedFirst)).toBe(true);

      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.device_reset.complete',
          targetType: 'device_reset_request',
          actorId: USER_ID,
          targetId: RESET_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { scope: 'device_reset' },
        }),
      ]);
    });

    it('rolls back the whole completion on a mid-transaction fault after the password update', async () => {
      const state = {
        passwordHash: 'original-hash',
        resetStatus: 'PENDING',
        sessionsRevoked: false,
        devicesRevoked: false,
        codesRevoked: false,
        codesInserted: false,
      };
      class TxRollbackRuntime extends FakeIdentityRuntime {
        override async withAuthTx<T>(
          fn: (client: AuthQueryExecutor) => Promise<T>,
        ): Promise<T> {
          const snapshot = { ...state };
          try {
            return await super.withAuthTx(fn);
          } catch (error) {
            // Simulate PostgreSQL transaction rollback for the in-memory fixture.
            Object.assign(state, snapshot);
            throw error;
          }
        }
      }
      const runtime = new TxRollbackRuntime((text, values) => {
        if (text.startsWith('SELECT id, user_id, device_id, status')) {
          return { rows: [resetRow()] };
        }
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: USER_ID }] };
        if (text.startsWith('UPDATE users SET password_hash')) {
          state.passwordHash = values[1] as string;
          return { rows: [{ id: USER_ID }] };
        }
        if (
          text.startsWith('UPDATE device_reset_requests') &&
          text.includes("SET status = 'COMPLETED'")
        ) {
          state.resetStatus = 'COMPLETED';
          return { rows: [{ id: RESET_ID }] };
        }
        if (text.startsWith('UPDATE sessions')) {
          state.sessionsRevoked = true;
          return { rows: [] };
        }
        if (text.startsWith('UPDATE trusted_devices')) {
          state.devicesRevoked = true;
          return { rows: [] };
        }
        if (text.startsWith('UPDATE recovery_codes')) {
          state.codesRevoked = true;
          return { rows: [] };
        }
        if (text.startsWith('INSERT INTO recovery_codes')) {
          state.codesInserted = true;
          throw new Error('injected fault after password update');
        }
        return undefined;
      });
      await expect(
        new DeviceResetService(runtime).completeReset(
          makeDeviceContext(),
          { newPassword: STRONG_PASSWORD },
          requestMeta(),
        ),
      ).rejects.toThrow('injected fault after password update');

      expect(state).toEqual({
        passwordHash: 'original-hash',
        resetStatus: 'PENDING',
        sessionsRevoked: false,
        devicesRevoked: false,
        codesRevoked: false,
        codesInserted: false,
      });
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
      const writeQueries = runtime.queries.filter(
        (q) =>
          q.text.startsWith('UPDATE') || q.text.startsWith('INSERT'),
      );
      expect(writeQueries.length).toBeGreaterThanOrEqual(5);
      expect(new Set(writeQueries.map((q) => q.tx)).size).toBe(1);
    });

    it('maps trigger backstops SE108 -> RESET_NOT_READY, SE109 -> RESET_EXPIRED and SE107 -> RESET_NOT_PENDING', async () => {
      const cases: Array<[string, number, string]> = [
        ['SE108', 409, 'RESET_NOT_READY'],
        ['SE109', 409, 'RESET_EXPIRED'],
        ['SE107', 409, 'RESET_NOT_PENDING'],
      ];
      for (const [sqlstate, status, code] of cases) {
        const runtime = new FakeIdentityRuntime(
          completeHandler({ row: resetRow(), updateError: { code: sqlstate } }),
        );
        const error = await expectSeerError(
          new DeviceResetService(runtime).completeReset(
            makeDeviceContext(),
            { newPassword: STRONG_PASSWORD },
            requestMeta(),
          ),
        );
        expect(error).toMatchObject({ status, code });
      }
    });
  });

  describe('cancelWithSession', () => {
    function cancelHandler(state: { updatedRow?: { id: string }; error?: unknown }): QueryHandler {
      return (text) => {
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: USER_ID }] };
        if (text.startsWith('UPDATE device_reset_requests')) {
          if (state.error !== undefined) throw state.error;
          return { rows: state.updatedRow ? [state.updatedRow] : [] };
        }
        return undefined;
      };
    }

    it('returns 409 RESET_NOT_PENDING when there is no open request', async () => {
      const runtime = new FakeIdentityRuntime(cancelHandler({}));
      const error = await expectSeerError(
        new DeviceResetService(runtime).cancelWithSession(
          makeSessionContext(),
          requestMeta(),
        ),
      );
      expect(error).toMatchObject({ status: 409, code: 'RESET_NOT_PENDING' });
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('cancels with reason REAUTH_SESSION, the session id and audits reason_code + scope', async () => {
      const runtime = new FakeIdentityRuntime(cancelHandler({ updatedRow: { id: RESET_ID } }));
      const meta = requestMeta();
      const context = makeSessionContext();
      await new DeviceResetService(runtime).cancelWithSession(context, meta);
      const update = runtime.queries.find((q) =>
        q.text.startsWith('UPDATE device_reset_requests'),
      );
      expect(update?.text).toContain("cancel_reason = 'REAUTH_SESSION'");
      expect(update?.text).toContain('cancelled_by_session_id = $3');
      expect(update?.values).toEqual([USER_ID, new Date(runtime.nowValue), SESSION_ID]);
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.device_reset.cancel',
          targetType: 'device_reset_request',
          actorId: USER_ID,
          targetId: RESET_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { reason_code: 'REAUTH_SESSION', scope: 'device_reset' },
        }),
      ]);
    });

    it('maps session-age SE112 -> 403 RESET_CANCEL_DENIED, reauth SE114 -> 403 REAUTH_REQUIRED and revoked SE113 -> 401', async () => {
      const cases: Array<[string, number, string]> = [
        ['SE112', 403, 'RESET_CANCEL_DENIED'],
        ['SE114', 403, 'REAUTH_REQUIRED'],
        ['SE113', 401, 'UNAUTHENTICATED'],
      ];
      for (const [sqlstate, status, code] of cases) {
        const runtime = new FakeIdentityRuntime(
          cancelHandler({ error: { code: sqlstate } }),
        );
        const error = await expectSeerError(
          new DeviceResetService(runtime).cancelWithSession(
            makeSessionContext(),
            requestMeta(),
          ),
        );
        expect(error).toMatchObject({ status, code });
      }
    });
  });
});
