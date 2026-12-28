import {
  HashPermitExceededError,
  deriveCsrfToken,
  hashCsrfToken,
  hashToken,
} from '../crypto/index.js';
import { SeerError } from '../common/errors/index.js';
import {
  FakeIdentityRuntime,
  makeSessionContext,
  requestMeta,
  testConfig,
} from '../../test/unit/identity-fakes.js';
import { DEVICE_TTL_MS, REAUTH_WINDOW_MS, SESSION_IDLE_MS } from './auth.constants.js';
import { SessionService } from './session.service.js';
import type { SessionContext } from './auth.types.js';

const CONFIG = testConfig();
const STRONG = 'quiet river lantern meadow 4821';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SESSION_ID = '33333333-3333-4333-8333-333333333333';

async function expectSeerError(promise: Promise<unknown>): Promise<SeerError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    return error as SeerError;
  }
  throw new Error('expected SeerError');
}

describe('SessionService', () => {
  describe('resolveSession', () => {
    const token = 'raw-session-token';
    const tokenHash = hashToken(token);

    function joinedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: SESSION_ID,
        user_id: USER_ID,
        created_at: new Date('2026-06-01T12:00:00.000Z'),
        expires_at: new Date('2026-06-08T12:00:00.000Z'),
        absolute_expires_at: new Date('2026-07-01T12:00:00.000Z'),
        reauthenticated_at: new Date('2026-06-01T12:00:00.000Z'),
        last_seen_at: new Date('2026-06-01T12:00:00.000Z'),
        username: 'Alice_1',
        reporting_currency: 'LKR',
        time_zone: 'UTC',
        preferences: {},
        user_created_at: new Date('2026-06-01T12:00:00.000Z'),
        deletion_requested_at: null,
        deletion_effective_at: null,
        ...overrides,
      };
    }

    function expiryRuntime(
      fixture: {
        revokedAt: Date | null;
        expiresAt: Date;
        absoluteExpiresAt: Date;
        deletionRequestedAt?: Date | null;
        deletionEffectiveAt?: Date | null;
      },
      error?: Error,
    ): FakeIdentityRuntime {
      const runtime = new FakeIdentityRuntime((text, values) => {
        if (error) throw error;
        if (text.includes('FROM sessions s')) {
          const now = values[1] as Date;
          if (
            values[0] === undefined ||
            !Buffer.from(values[0] as Buffer).equals(tokenHash) ||
            fixture.revokedAt !== null ||
            fixture.expiresAt.getTime() <= now.getTime() ||
            fixture.absoluteExpiresAt.getTime() <= now.getTime()
          ) {
            return { rows: [] };
          }
          return {
            rows: [
              joinedRow({
                expires_at: fixture.expiresAt,
                absolute_expires_at: fixture.absoluteExpiresAt,
                deletion_requested_at: fixture.deletionRequestedAt ?? null,
                deletion_effective_at: fixture.deletionEffectiveAt ?? null,
              }),
            ],
          };
        }
        if (text.startsWith('UPDATE sessions')) {
          const now = values[1] as Date;
          const idle = values[2] as Date;
          const expiresAt = new Date(
            Math.min(idle.getTime(), fixture.absoluteExpiresAt.getTime()),
          );
          return { rows: [{ expires_at: expiresAt, last_seen_at: now }] };
        }
        return undefined;
      });
      return runtime;
    }

    it('rejects a missing token with 401 UNAUTHENTICATED without touching the database', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new SessionService(runtime);

      const error = await expectSeerError(service.resolveSession(undefined));
      expect(error.status).toBe(401);
      expect(error.code).toBe('UNAUTHENTICATED');
      expect(runtime.txCount).toBe(0);
    });

    it('applies lazy idle and absolute expiry using the injected clock', async () => {
      const base = Date.UTC(2026, 5, 1, 12, 0, 0);
      const fixture = {
        revokedAt: null,
        expiresAt: new Date(base + 60_000),
        absoluteExpiresAt: new Date(base + 120_000),
      };
      const runtime = expiryRuntime(fixture);
      runtime.nowValue = base;
      const service = new SessionService(runtime);

      const context = await service.resolveSession(token);
      expect(context.session.id).toBe(SESSION_ID);
      expect(context.user.username).toBe('Alice_1');
      expect(context.rawToken).toBe(token);
      expect(context.csrfToken).toBe(deriveCsrfToken(CONFIG.sessionServerKey, token));
      const update = runtime.queries.find((q) => q.text.startsWith('UPDATE sessions'));
      expect(update?.text).toContain('LEAST($3, absolute_expires_at)');
      expect((update?.values[1] as Date).getTime()).toBe(base);
      expect((update?.values[2] as Date).getTime()).toBe(base + SESSION_IDLE_MS);
      // Update result capped at absolute expiry is used in the attached session.
      expect(context.session.expiresAt.getTime()).toBe(base + 120_000);

      runtime.nowValue = base + 60_000; // expires_at <= now -> rejected
      const idleError = await expectSeerError(service.resolveSession(token));
      expect(idleError.code).toBe('UNAUTHENTICATED');

      fixture.expiresAt = new Date(base + 10_000_000);
      fixture.absoluteExpiresAt = new Date(base + 120_000);
      runtime.nowValue = base + 120_000; // absolute_expires_at <= now -> rejected
      expect((await expectSeerError(service.resolveSession(token))).code).toBe(
        'UNAUTHENTICATED',
      );

      fixture.expiresAt = new Date(base + 10_000_000);
      runtime.nowValue = base;
      const revokedRuntime = expiryRuntime({
        revokedAt: new Date(base - 1),
        expiresAt: fixture.expiresAt,
        absoluteExpiresAt: new Date(base + 10_000_000),
        deletionEffectiveAt: null,
      });
      revokedRuntime.nowValue = base;
      expect(
        (await expectSeerError(new SessionService(revokedRuntime).resolveSession(token))).code,
      ).toBe('UNAUTHENTICATED');
    });

    it('returns 423 PROFILE_SUSPENDED for suspended or grace-period profiles', async () => {
      const base = Date.UTC(2026, 5, 1, 12, 0, 0);
      const runtime = expiryRuntime({
        revokedAt: null,
        expiresAt: new Date(base + 60_000),
        absoluteExpiresAt: new Date(base + 120_000),
        deletionRequestedAt: new Date(base - 86400_000),
        deletionEffectiveAt: new Date(base - 1000),
      });
      runtime.nowValue = base;
      const suspended = await expectSeerError(new SessionService(runtime).resolveSession(token));
      expect(suspended.status).toBe(423);
      expect(suspended.code).toBe('PROFILE_SUSPENDED');

      const graceRuntime = expiryRuntime({
        revokedAt: null,
        expiresAt: new Date(base + 60_000),
        absoluteExpiresAt: new Date(base + 120_000),
        deletionRequestedAt: new Date(base - 1000),
        deletionEffectiveAt: new Date(base + 86400_000),
      });
      graceRuntime.nowValue = base;
      const grace = await expectSeerError(new SessionService(graceRuntime).resolveSession(token));
      expect(grace.status).toBe(423);
      expect(grace.code).toBe('PROFILE_SUSPENDED');
    });
  });

  describe('getSessionView', () => {
    it('returns the user, re-derived csrf, reauth expiry, session expiry and no reset banner', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new SessionService(runtime);
      const now = runtime.nowValue;
      const context = makeSessionContext({
        session: {
          reauthenticatedAt: new Date(now - 10 * 60_000),
          expiresAt: new Date(now + 5 * 86_400_000),
        } as SessionContext['session'],
      });

      const view = await service.getSessionView(context, requestMeta());
      expect(view).toEqual({
        user: context.user,
        csrfToken: context.csrfToken,
        reauthenticatedUntil: new Date(now + (REAUTH_WINDOW_MS - 10 * 60_000)).toISOString(),
        expiresAt: context.session.expiresAt.toISOString(),
        pendingDeviceReset: null,
      });

      const noReauth = await service.getSessionView(
        makeSessionContext({
          session: {
            reauthenticatedAt: null,
          } as SessionContext['session'],
        }),
        requestMeta(),
      );
      expect(noReauth.reauthenticatedUntil).toBeNull();
    });

    const RESET_ID = '55555555-5555-4555-8555-555555555555';
    const DEVICE_ID = '66666666-6666-4666-8666-666666666666';
    const requested = new Date('2026-06-01T10:00:00.000Z');
    const effective = new Date(requested.getTime() + 48 * 3_600_000);
    const expires = new Date(effective.getTime() + 7 * 86_400_000);

    function resetRow(
      overrides: Partial<{
        status: 'PENDING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';
        expires_at: Date;
      }> = {},
    ): Record<string, unknown> {
      return {
        id: RESET_ID,
        user_id: USER_ID,
        device_id: DEVICE_ID,
        status: overrides.status ?? 'PENDING',
        created_at: requested,
        effective_at: effective,
        expires_at: overrides.expires_at ?? expires,
      };
    }

    it('shows the latest PENDING request as the reset banner', async () => {
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM device_reset_requests')) return { rows: [resetRow()] };
        return undefined;
      });
      const service = new SessionService(runtime);
      const view = await service.getSessionView(makeSessionContext(), requestMeta());
      expect(view.pendingDeviceReset).toEqual({
        status: 'PENDING',
        requestedAt: requested.toISOString(),
        effectiveAt: effective.toISOString(),
        expiresAt: expires.toISOString(),
      });
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('returns null for the banner when the latest request is closed', async () => {
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM device_reset_requests')) {
          return { rows: [resetRow({ status: 'CANCELLED' })] };
        }
        return undefined;
      });
      const service = new SessionService(runtime);
      const view = await service.getSessionView(makeSessionContext(), requestMeta());
      expect(view.pendingDeviceReset).toBeNull();
      expect(runtime.queries.some((q) => q.text.includes("SET status = 'EXPIRED'"))).toBe(false);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('lazily marks an expired PENDING request EXPIRED, audits it and hides the banner', async () => {
      let expired = false;
      const defaultNow = Date.UTC(2026, 5, 1, 12, 0, 0);
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM device_reset_requests')) {
          return {
            rows: [
              resetRow({
                status: expired ? 'EXPIRED' : 'PENDING',
                expires_at: new Date(defaultNow - 60_000),
              }),
            ],
          };
        }
        if (text.includes("SET status = 'EXPIRED'")) {
          expired = true;
          return { rows: [{ ...resetRow({ status: 'EXPIRED' }) }] };
        }
        return undefined;
      });
      const service = new SessionService(runtime);
      const meta = requestMeta();
      const view = await service.getSessionView(makeSessionContext(), meta);
      expect(view.pendingDeviceReset).toBeNull();
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.device_reset.expire',
          targetType: 'device_reset_request',
          actorId: USER_ID,
          targetId: RESET_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
        }),
      ]);
    });
  });

  describe('logout, session and device lists and revocation', () => {
    it('revokes the current session and writes auth.signout within the transaction', async () => {
      const runtime = new FakeIdentityRuntime((text) =>
        text.includes('UPDATE sessions SET revoked_at')
          ? { rows: [{ id: SESSION_ID }] }
          : undefined,
      );
      const service = new SessionService(runtime);
      const context = makeSessionContext();
      const meta = requestMeta();

      await service.logout(context, meta);

      const update = runtime.queries.find((q) => q.text.includes('UPDATE sessions SET revoked_at'));
      expect(update?.text).toContain('revoked_at IS NULL');
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.signout',
          targetType: 'session',
          actorId: USER_ID,
          targetId: SESSION_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { scope: 'signout' },
        }),
      ]);
    });

    it('lists active sessions with lazy expiry filtering and current flag', async () => {
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM sessions s') && text.includes('LEFT JOIN trusted_devices')) {
          return {
            rows: [
              {
                id: SESSION_ID,
                created_at: new Date('2026-06-01T12:00:00.000Z'),
                last_seen_at: new Date('2026-06-02T12:00:00.000Z'),
                device_name: null,
              },
              {
                id: OTHER_SESSION_ID,
                created_at: new Date('2026-06-01T11:00:00.000Z'),
                last_seen_at: new Date('2026-06-01T11:30:00.000Z'),
                device_name: 'Laptop',
              },
            ],
          };
        }
        return undefined;
      });
      const service = new SessionService(runtime);
      const list = await service.listSessions(makeSessionContext());

      expect(list).toEqual({
        items: [
          {
            id: SESSION_ID,
            current: true,
            createdAt: '2026-06-01T12:00:00.000Z',
            lastSeenAt: '2026-06-02T12:00:00.000Z',
            deviceName: null,
          },
          {
            id: OTHER_SESSION_ID,
            current: false,
            createdAt: '2026-06-01T11:00:00.000Z',
            lastSeenAt: '2026-06-01T11:30:00.000Z',
            deviceName: 'Laptop',
          },
        ],
      });
      const query = runtime.queries[0];
      expect(query?.text).toContain('s.revoked_at IS NULL');
      expect(query?.text).toContain('s.expires_at > $2');
      expect(query?.text).toContain('s.absolute_expires_at > $2');
      expect(query?.values).toEqual([USER_ID, new Date(runtime.nowValue)]);
    });

    it('returns 404 for malformed or foreign/missing session ids and audits owned revokes', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new SessionService(runtime);
      const meta = requestMeta();

      const malformed = await expectSeerError(
        service.revokeSession(makeSessionContext(), 'not-a-uuid', meta),
      );
      expect(malformed.status).toBe(404);
      expect(malformed.code).toBe('NOT_FOUND');
      expect(runtime.txCount).toBe(0);

      const missing = await expectSeerError(
        service.revokeSession(makeSessionContext(), OTHER_SESSION_ID, meta),
      );
      expect(missing.code).toBe('NOT_FOUND');

      runtime.handler = (text) =>
        text.includes('UPDATE sessions SET revoked_at') ? { rows: [{ id: OTHER_SESSION_ID }] } : undefined;
      const result = await service.revokeSession(
        makeSessionContext(),
        OTHER_SESSION_ID,
        meta,
      );
      expect(result).toEqual({ clearedCurrent: false });
      const update = runtime.queries.find((q) => q.text.includes('UPDATE sessions SET revoked_at'));
      expect(update?.values[0]).toBe(OTHER_SESSION_ID);
      expect(update?.values[1]).toBe(USER_ID);
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.session.revoke',
          targetType: 'session',
          actorId: USER_ID,
          targetId: OTHER_SESSION_ID,
          outcome: 'SUCCESS',
        }),
      ]);

      const current = await service.revokeSession(makeSessionContext(), SESSION_ID, meta);
      expect(current).toEqual({ clearedCurrent: true });
    });

    it('lists active trusted devices (empty until M6) and revokes owned devices', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new SessionService(runtime);
      expect(await service.listDevices(makeSessionContext())).toEqual({ items: [] });

      const deviceId = '44444444-4444-4444-8444-444444444444';
      const deviceToken = 'device-token-value';
      runtime.handler = (text) => {
        if (text.includes('SELECT id, name, platform')) {
          return {
            rows: [
              {
                id: deviceId,
                name: 'Phone',
                platform: 'iOS',
                last_used_at: new Date('2026-06-01T10:00:00.000Z'),
                expires_at: new Date('2026-09-01T10:00:00.000Z'),
              },
            ],
          };
        }
        if (text.includes('UPDATE trusted_devices')) {
          return { rows: [{ id: deviceId, token_hash: hashToken(deviceToken) }] };
        }
        return undefined;
      };

      expect(await service.listDevices(makeSessionContext())).toEqual({
        items: [
          {
            id: deviceId,
            name: 'Phone',
            platform: 'iOS',
            current: false,
            lastUsedAt: '2026-06-01T10:00:00.000Z',
            expiresAt: '2026-09-01T10:00:00.000Z',
          },
        ],
      });

      const malformed = await expectSeerError(
        service.revokeDevice(makeSessionContext(), 'bad', deviceToken, requestMeta()),
      );
      expect(malformed.code).toBe('NOT_FOUND');

      const meta = requestMeta();
      const result = await service.revokeDevice(
        makeSessionContext(),
        deviceId,
        deviceToken,
        meta,
      );
      expect(result).toEqual({ clearedDeviceCookie: true });
      const update = runtime.queries.find((q) => q.text.includes('UPDATE trusted_devices'));
      expect(update?.values[0]).toBe(deviceId);
      expect(update?.values[1]).toBe(USER_ID);
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.trusted_device.revoke',
          targetType: 'trusted_device',
          targetId: deviceId,
          outcome: 'SUCCESS',
        }),
      ]);

      const otherCookie = await service.revokeDevice(
        makeSessionContext(),
        deviceId,
        'different-device-token',
        requestMeta(),
      );
      expect(otherCookie).toEqual({ clearedDeviceCookie: false });
    });

    it('marks the caller device current in GET /trusted-devices when its cookie matches', async () => {
      const deviceId = '44444444-4444-4444-8444-444444444444';
      const token = 'matching-device-token';
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('SELECT id, name, platform, token_hash')) {
          return {
            rows: [
              {
                id: deviceId,
                name: 'Phone',
                platform: 'iOS',
                token_hash: hashToken(token),
                last_used_at: new Date('2026-06-01T10:00:00.000Z'),
                expires_at: new Date('2026-09-01T10:00:00.000Z'),
              },
            ],
          };
        }
        return undefined;
      });
      const service = new SessionService(runtime);
      const current = await service.listDevices(makeSessionContext(), token);
      expect(current.items[0]?.current).toBe(true);
      const other = await service.listDevices(makeSessionContext(), 'another-token');
      expect(other.items[0]?.current).toBe(false);
      const none = await service.listDevices(makeSessionContext());
      expect(none.items[0]?.current).toBe(false);
    });

    it('creates a trusted device: validates the body, stores only the token hash, expires in 90 days and audits', async () => {
      const deviceId = '44444444-4444-4444-8444-444444444444';
      let insertedRow:
        | {
            id: string;
            name: string;
            platform: string;
            last_used_at: Date;
            expires_at: Date;
          }
        | undefined;
      const runtime = new FakeIdentityRuntime((text, values) => {
        if (text.includes('INSERT INTO trusted_devices')) {
          const now = values[4] as Date;
          const expiresAt = values[5] as Date;
          insertedRow = {
            id: deviceId,
            name: values[1] as string,
            platform: values[2] as string,
            last_used_at: now,
            expires_at: expiresAt,
          };
          return { rows: [insertedRow] };
        }
        return undefined;
      });
      const service = new SessionService(runtime);
      const meta = requestMeta();

      const { result, deviceToken } = await service.createDevice(
        makeSessionContext(),
        { name: 'Phone', platform: 'iOS' },
        meta,
      );

      expect(deviceToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const insert = runtime.queries.find((q) => q.text.includes('INSERT INTO trusted_devices'));
      expect(insert?.values[0]).toBe(USER_ID);
      expect(insert?.values[1]).toBe('Phone');
      expect(insert?.values[2]).toBe('iOS');
      expect(Buffer.from(insert?.values[3] as Buffer).equals(hashToken(deviceToken))).toBe(true);
      expect(insert?.values[3]).not.toBe(deviceToken);
      expect((insert?.values[4] as Date).getTime()).toBe(runtime.nowValue);
      expect((insert?.values[5] as Date).getTime()).toBe(runtime.nowValue + DEVICE_TTL_MS);
      expect(result).toEqual({
        id: deviceId,
        name: 'Phone',
        platform: 'iOS',
        current: true,
        lastUsedAt: new Date(runtime.nowValue).toISOString(),
        expiresAt: new Date(runtime.nowValue + DEVICE_TTL_MS).toISOString(),
      });
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.trusted_device.create',
          targetType: 'trusted_device',
          actorId: USER_ID,
          targetId: deviceId,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { scope: 'trusted_device' },
        }),
      ]);
      expect(insertedRow?.expires_at.getTime()).toBe(runtime.nowValue + DEVICE_TTL_MS);
    });

    it('rejects invalid DeviceCreate bodies with 422 and creates nothing', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new SessionService(runtime);
      for (const body of [
        { name: '', platform: 'iOS' },
        { name: 'x'.repeat(65), platform: 'iOS' },
        { name: 'Phone', platform: '' },
        { name: 'Phone', platform: 'p'.repeat(101) },
        { name: 'Phone' },
        { name: 'Phone', platform: 'iOS', extra: true },
        null,
      ]) {
        const error = await expectSeerError(
          service.createDevice(makeSessionContext(), body, requestMeta()),
        );
        expect(error.status).toBe(422);
        expect(error.code).toBe('VALIDATION_FAILED');
      }
      expect(runtime.txCount).toBe(0);
    });
  });

  describe('reauth', () => {
    function passwordRuntime(): FakeIdentityRuntime {
      return new FakeIdentityRuntime((text) => {
        if (text.includes('SELECT password_hash FROM users')) {
          return { rows: [{ password_hash: 'stored-hash' }] };
        }
        if (text.includes('UPDATE sessions')) {
          return {
            rows: [
              {
                id: SESSION_ID,
                created_at: new Date('2026-06-01T12:00:00.000Z'),
              },
            ],
          };
        }
        return undefined;
      });
    }

    it('enforces the per-session and per-address rate limits before verifying', async () => {
      const runtime = passwordRuntime();
      runtime.rateLimitDecision = { allowed: false, retryAfterSeconds: 900, remaining: 0 };
      const service = new SessionService(runtime);

      const error = await expectSeerError(
        service.reauth(makeSessionContext(), { password: STRONG }, requestMeta()),
      );
      expect(error.status).toBe(429);
      expect(error.retryAfterSeconds).toBe(900);
      expect(runtime.rateLimitTargets[0]?.map((t) => [t.rule.scope, t.subject])).toEqual([
        ['security.reauth.session.15m', SESSION_ID],
        ['security.credential.address.hour', '203.0.113.7'],
      ]);
      expect(runtime.verifyCalls).toHaveLength(0);
    });

    it('returns 401 INVALID_CREDENTIALS with a best-effort failure audit on wrong password', async () => {
      const runtime = passwordRuntime();
      runtime.verifyResult = false;
      const service = new SessionService(runtime);
      const meta = requestMeta();

      const error = await expectSeerError(
        service.reauth(makeSessionContext(), { password: 'wrong password' }, meta),
      );
      expect(error.status).toBe(401);
      expect(error.code).toBe('INVALID_CREDENTIALS');
      expect(runtime.auditBestEffortEvents).toEqual([
        expect.objectContaining({
          action: 'auth.password.reauth.failure',
          targetType: 'session',
          actorId: USER_ID,
          targetId: SESSION_ID,
          outcome: 'FAILURE',
          requestId: meta.requestId,
          metadata: { reason_code: 'INVALID_CREDENTIALS' },
        }),
      ]);
      expect(runtime.queries.some((q) => q.text.startsWith('UPDATE sessions'))).toBe(false);
    });

    it('maps permit errors to 429', async () => {
      const runtime = passwordRuntime();
      runtime.verifyError = new HashPermitExceededError();
      const service = new SessionService(runtime);
      const error = await expectSeerError(
        service.reauth(makeSessionContext(), { password: STRONG }, requestMeta()),
      );
      expect(error.status).toBe(429);
      expect(error.retryAfterSeconds).toBe(1);
    });

    it('rotates token and csrf in place on the same session row without rewriting created_at', async () => {
      const runtime = passwordRuntime();
      runtime.verifyResult = true;
      const service = new SessionService(runtime);
      const context = makeSessionContext();
      const meta = requestMeta();

      const { result, sessionToken } = await service.reauth(
        context,
        { password: STRONG },
        meta,
      );

      expect(sessionToken).not.toBe(context.rawToken);
      expect(result.csrfToken).toBe(deriveCsrfToken(CONFIG.sessionServerKey, sessionToken));
      expect(result.csrfToken).not.toBe(context.csrfToken);
      expect(result.reauthenticatedUntil).toBe(
        new Date(runtime.nowValue + REAUTH_WINDOW_MS).toISOString(),
      );
      const update = runtime.queries.find((q) => q.text.startsWith('UPDATE sessions'));
      expect(update?.text).toContain('SET token_hash = $2');
      expect(update?.text).toContain('csrf_token_hash = $3');
      expect(update?.text).toMatch(/WHERE id = \$1 AND user_id = \$6/);
      expect(update?.text).not.toMatch(/created_at\s*=/);
      expect(update?.values[0]).toBe(SESSION_ID);
      expect(update?.values[1]).toEqual(hashToken(sessionToken));
      expect(update?.values[2]).toEqual(hashCsrfToken(result.csrfToken));
      expect(update?.values[5]).toBe(USER_ID);
      // The audit catalogue has no success event for reauth: no audit row is written.
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
      expect(runtime.auditBestEffortEvents).toHaveLength(0);
    });
  });

  describe('changePassword', () => {
    function changeRuntime(): FakeIdentityRuntime {
      return new FakeIdentityRuntime((text) => {
        if (text.includes('SELECT password_hash FROM users')) {
          return { rows: [{ password_hash: 'stored-hash' }] };
        }
        if (text.includes('UPDATE users SET password_hash')) {
          return { rows: [{ id: USER_ID }] };
        }
        if (text.includes('UPDATE sessions') && text.includes('RETURNING id')) {
          return { rows: [{ id: SESSION_ID }] };
        }
        return undefined;
      });
    }

    it('applies the per-session and per-address password-change limits first', async () => {
      const runtime = changeRuntime();
      runtime.rateLimitDecision = { allowed: false, retryAfterSeconds: 120, remaining: 0 };
      const service = new SessionService(runtime);
      const error = await expectSeerError(
        service.changePassword(
          makeSessionContext(),
          { currentPassword: STRONG, newPassword: STRONG },
          requestMeta(),
        ),
      );
      expect(error.status).toBe(429);
      expect(error.retryAfterSeconds).toBe(120);
      expect(runtime.rateLimitTargets[0]?.map((t) => [t.rule.scope, t.subject])).toEqual([
        ['security.password.session.15m', SESSION_ID],
        ['security.credential.address.hour', '203.0.113.7'],
      ]);
      expect(runtime.verifyCalls).toHaveLength(0);
    });

    it('rejects wrong current password and D1-invalid newPassword at the right stage', async () => {
      const runtime = changeRuntime();
      runtime.verifyResult = false;
      const service = new SessionService(runtime);
      const wrong = await expectSeerError(
        service.changePassword(
          makeSessionContext(),
          { currentPassword: 'wrong', newPassword: STRONG },
          requestMeta(),
        ),
      );
      expect(wrong.code).toBe('INVALID_CREDENTIALS');

      runtime.verifyResult = true;
      const d1 = await expectSeerError(
        service.changePassword(
          makeSessionContext(),
          { currentPassword: STRONG, newPassword: 'my Alice_1 password' },
          requestMeta(),
        ),
      );
      expect(d1.status).toBe(422);
      expect(d1.fields?.[0]).toMatchObject({
        path: 'newPassword',
        code: 'PASSWORD_CONTAINS_USERNAME',
      });
      expect(runtime.queries.some((q) => q.text.includes('UPDATE users SET password_hash'))).toBe(
        false,
      );
    });

    it('updates the hash, revokes other sessions and all devices, rotates in place and reissues codes', async () => {
      const runtime = changeRuntime();
      runtime.verifyResult = true;
      const service = new SessionService(runtime);
      const context = makeSessionContext();
      const meta = requestMeta();

      const { result, sessionToken } = await service.changePassword(
        context,
        { currentPassword: STRONG, newPassword: 'second quiet river lantern 4821' },
        meta,
      );

      expect(result.recoveryCodes).toHaveLength(10);
      expect(result.recoveryCodes.every((code) => /^[A-Z2-7]{26}$/.test(code))).toBe(true);
      expect(result.csrfToken).toBe(deriveCsrfToken(CONFIG.sessionServerKey, sessionToken));
      expect(sessionToken).not.toBe(context.rawToken);

      const texts = runtime.queries.map((q) => q.text);
      expect(texts.some((t) => t.includes('UPDATE users SET password_hash'))).toBe(true);
      const revokeOthers = runtime.queries.find(
        (q) => q.text.includes('UPDATE sessions SET revoked_at') && q.text.includes('id <> $2'),
      );
      expect(revokeOthers?.values).toEqual([USER_ID, SESSION_ID, new Date(runtime.nowValue)]);
      const revokeDevices = runtime.queries.find((q) =>
        q.text.includes('UPDATE trusted_devices SET revoked_at'),
      );
      expect(revokeDevices?.text).toContain('WHERE user_id = $1');
      expect(revokeDevices?.values[0]).toBe(USER_ID);
      const revokeCodes = runtime.queries.find((q) =>
        q.text.includes('UPDATE recovery_codes SET revoked_at'),
      );
      expect(revokeCodes?.values[0]).toBe(USER_ID);
      const insertCodes = runtime.queries.find((q) => q.text.includes('INSERT INTO recovery_codes'));
      expect(insertCodes?.values).toHaveLength(11);

      const rotate = runtime.queries.find(
        (q) =>
          q.text.includes('UPDATE sessions') &&
          q.text.includes('SET token_hash = $3') &&
          q.text.includes('reauthenticated_at = $5'),
      );
      expect(rotate).toBeDefined();
      expect(rotate?.text).toMatch(/WHERE id = \$1 AND user_id = \$2/);
      expect(rotate?.text).not.toMatch(/created_at\s*=/);
      expect(rotate?.values[0]).toBe(SESSION_ID);
      expect(rotate?.values[1]).toBe(USER_ID);
      expect(rotate?.values[2]).toEqual(hashToken(sessionToken));
      expect(rotate?.values[3]).toEqual(hashCsrfToken(result.csrfToken));

      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.password.change',
          targetType: 'user',
          actorId: USER_ID,
          targetId: USER_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { scope: 'password_change' },
        }),
      ]);
    });
  });

  describe('regenerateRecoveryCodes', () => {
    function regenRuntime(): FakeIdentityRuntime {
      return new FakeIdentityRuntime((text) => {
        if (text.includes('SELECT password_hash FROM users')) {
          return { rows: [{ password_hash: 'stored-hash' }] };
        }
        if (text.includes('UPDATE sessions')) {
          return { rows: [{ id: SESSION_ID }] };
        }
        return undefined;
      });
    }

    it('applies the per-session and per-address recovery-code limits first', async () => {
      const runtime = regenRuntime();
      runtime.rateLimitDecision = { allowed: false, retryAfterSeconds: 60, remaining: 0 };
      const service = new SessionService(runtime);
      const error = await expectSeerError(
        service.regenerateRecoveryCodes(
          makeSessionContext(),
          { password: STRONG },
          requestMeta(),
        ),
      );
      expect(error.status).toBe(429);
      expect(error.retryAfterSeconds).toBe(60);
      expect(runtime.rateLimitTargets[0]?.map((t) => [t.rule.scope, t.subject])).toEqual([
        ['security.recovery_regen.session.15m', SESSION_ID],
        ['security.credential.address.hour', '203.0.113.7'],
      ]);
      expect(runtime.verifyCalls).toHaveLength(0);
    });

    it('rejects wrong password with 401', async () => {
      const runtime = regenRuntime();
      runtime.verifyResult = false;
      const service = new SessionService(runtime);
      const error = await expectSeerError(
        service.regenerateRecoveryCodes(makeSessionContext(), { password: 'bad' }, requestMeta()),
      );
      expect(error.status).toBe(401);
      expect(error.code).toBe('INVALID_CREDENTIALS');
    });

    it('refreshes the reauth window, rotates codes, keeps the session token and audits', async () => {
      const runtime = regenRuntime();
      runtime.verifyResult = true;
      const service = new SessionService(runtime);
      const context = makeSessionContext();
      const meta = requestMeta();

      const result = await service.regenerateRecoveryCodes(
        context,
        { password: STRONG },
        meta,
      );

      expect(result.recoveryCodes).toHaveLength(10);
      const sessionUpdate = runtime.queries.find((q) => q.text.startsWith('UPDATE sessions'));
      expect(sessionUpdate?.text).toContain('reauthenticated_at = $3');
      expect(sessionUpdate?.text).not.toContain('token_hash');
      expect(sessionUpdate?.text).not.toContain('csrf_token_hash');
      expect((sessionUpdate?.values[2] as Date).getTime()).toBe(runtime.nowValue);
      expect(runtime.queries.some((q) => q.text.includes('INSERT INTO recovery_codes'))).toBe(true);
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.recovery_code.regenerate',
          targetType: 'user',
          actorId: USER_ID,
          targetId: USER_ID,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          metadata: { scope: 'recovery_codes' },
        }),
      ]);
    });
  });
});
