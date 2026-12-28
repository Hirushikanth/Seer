import { jest } from '@jest/globals';
import type { Server } from 'node:http';
import request from 'supertest';
import { hashRecoveryCode } from '../../src/crypto/index.js';
import { withOwnerClient } from './helpers.js';
import {
  cookieValue,
  createIdentityTestApp,
  findSetCookie,
  getSetCookies,
  resetIdentityTestState,
  signin,
  signupUser,
  type SignedUpUser,
  type TestIdentityApp,
} from './identity-helpers.js';
import {
  auditRowsForRequest,
  createTrustedDevice,
  ownerQuery,
  reauthenticate,
} from './m6-helpers.js';

jest.setTimeout(180_000);

const DELETION_CONFIRM = 'DELETE MY ACCOUNT';
const NEW_PASSWORD = 'second quiet river lantern 7913';
const GRACE_MS = 30 * 24 * 3_600_000;

describe('profile deletion (PostgreSQL 16, booted Nest app)', () => {
  let testApp: TestIdentityApp;
  let server: Server;
  let config: TestIdentityApp['config'];

  beforeAll(async () => {
    testApp = await createIdentityTestApp();
    server = testApp.server;
    config = testApp.config;
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await resetIdentityTestState();
  });

  function deletionRequest(
    user: Pick<SignedUpUser, 'cookie' | 'csrf'>,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): request.Test {
    const req = request(server)
      .post('/api/v1/profile/deletion')
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf);
    for (const [key, value] of Object.entries(extraHeaders)) req.set(key, value);
    return req.send(body as Record<string, unknown>);
  }

  async function clearRateLimits(): Promise<void> {
    await withOwnerClient(async (client) => {
      await client.query('DELETE FROM auth_rate_limits');
    });
  }

  async function deletionState(userId: string): Promise<{
    requestedAt: Date | null;
    effectiveAt: Date | null;
    activeSessions: number;
    activeDevices: number;
    activeCodes: number;
  }> {
    return withOwnerClient(async (client) => {
      const user = await client.query<{
        deletion_requested_at: Date | null;
        deletion_effective_at: Date | null;
      }>(
        `SELECT deletion_requested_at, deletion_effective_at FROM users WHERE id = $1`,
        [userId],
      );
      const sessions = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM sessions
          WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`,
        [userId],
      );
      const devices = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM trusted_devices
          WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`,
        [userId],
      );
      const codes = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM recovery_codes
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
        [userId],
      );
      return {
        requestedAt: user.rows[0]?.deletion_requested_at ?? null,
        effectiveAt: user.rows[0]?.deletion_effective_at ?? null,
        activeSessions: sessions.rows[0]?.count ?? 0,
        activeDevices: devices.rows[0]?.count ?? 0,
        activeCodes: codes.rows[0]?.count ?? 0,
      };
    });
  }

  it('schedules deletion in 30 days, revokes all credentials, audits, clears cookies and ignores Idempotency-Key', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const before = await deletionState(user.userId);
    expect(before.activeSessions).toBe(1);
    expect(before.activeDevices).toBe(1);
    expect(before.activeCodes).toBe(10);

    const response = await deletionRequest(
      { cookie: `${user.cookie}; ${device.cookie}`, csrf: user.csrf },
      { password: user.password, confirm: DELETION_CONFIRM },
      { 'Idempotency-Key': 'ABCDEFGHIJKLMNOPQRSTUV' },
    );
    expect(response.status).toBe(202);
    expect(response.headers['idempotency-replayed']).toBeUndefined();
    const body = response.body as { requestedAt: string; effectiveAt: string };
    expect(Object.keys(body).sort()).toEqual(['effectiveAt', 'requestedAt']);
    expect(Date.parse(body.effectiveAt) - Date.parse(body.requestedAt)).toBe(GRACE_MS);

    const cookies = getSetCookies(response);
    const clearedSession = cookies.find((value) => value.startsWith('__Host-seer_session=;'));
    const clearedDevice = cookies.find((value) => value.startsWith('__Host-seer_device=;'));
    for (const header of [clearedSession, clearedDevice]) {
      expect(header).toBeDefined();
      expect(header).toContain('Max-Age=0');
      expect(header).toContain('Path=/');
      expect(header).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      expect(header).toContain('Secure');
      expect(header).toContain('HttpOnly');
      expect(header).toContain('SameSite=Lax');
    }

    const state = await deletionState(user.userId);
    expect(state.requestedAt?.toISOString()).toBe(body.requestedAt);
    expect(state.effectiveAt?.toISOString()).toBe(body.effectiveAt);
    expect(state.activeSessions).toBe(0);
    expect(state.activeDevices).toBe(0);
    expect(state.activeCodes).toBe(0);
    const allCodes = await ownerQuery<{ revoked_at: Date | null; used_at: Date | null }>(
      'SELECT revoked_at, used_at FROM recovery_codes WHERE user_id = $1',
      [user.userId],
    );
    expect(allCodes).toHaveLength(10);
    for (const code of allCodes) {
      expect(code.revoked_at).toBeInstanceOf(Date);
      expect(code.used_at).toBeNull();
    }

    const audit = await auditRowsForRequest(response.headers['x-request-id'] as string);
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'privacy.deletion.request',
        target_type: 'user',
        actor_id: user.userId,
        target_id: user.userId,
        outcome: 'SUCCESS',
        metadata: { scope: 'profile_deletion' },
      }),
    ]);

    // Not an idempotency-key endpoint: the supplied key is ignored and nothing is recorded.
    const idempotencyRows = await ownerQuery<{ count: number }>(
      'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1',
      [user.userId],
    );
    expect(idempotencyRows[0]?.count).toBe(0);

    // Revoked session/device cookies cannot authenticate; a repeat deletion request gets 401.
    expect((await request(server).get('/api/v1/session').set('Cookie', user.cookie)).status).toBe(
      401,
    );
    const deviceUse = await request(server)
      .get('/api/v1/auth/device-reset')
      .set('Cookie', device.cookie);
    expect(deviceUse.status).toBe(401);
    expect(findSetCookie(deviceUse, '__Host-seer_device')).toContain('Max-Age=0');
    const repeat = await deletionRequest(user, {
      password: user.password,
      confirm: DELETION_CONFIRM,
    });
    expect(repeat.status).toBe(401);
    expect((repeat.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects wrong password, stale reauth, bad confirm and unknown fields without changing state', async () => {
    const user = await signupUser(server, config);

    const wrongPassword = await deletionRequest(user, {
      password: 'not the right password',
      confirm: DELETION_CONFIRM,
    });
    expect(wrongPassword.status).toBe(401);
    expect((wrongPassword.body as { error: { code: string } }).error.code).toBe(
      'INVALID_CREDENTIALS',
    );

    for (const confirm of ['delete my account', 'DELETE', 'DELETE MY ACCOUNT ', 'DELETE  MY ACCOUNT']) {
      await clearRateLimits();
      const badConfirm = await deletionRequest(user, {
        password: user.password,
        confirm,
      });
      expect(badConfirm.status).toBe(422);
      const body = badConfirm.body as {
        error: { code: string; fields: Array<{ path: string }> };
      };
      expect(body.error.code).toBe('VALIDATION_FAILED');
      expect(body.error.fields[0]?.path).toBe('confirm');
    }
    await clearRateLimits();
    const unknownField = await deletionRequest(user, {
      password: user.password,
      confirm: DELETION_CONFIRM,
      extra: true,
    });
    expect(unknownField.status).toBe(422);
    expect((unknownField.body as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // Stale reauthentication -> 403 REAUTH_REQUIRED (and takes precedence before validation).
    await clearRateLimits();
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE sessions SET reauthenticated_at = now() - interval '16 minutes'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.userId],
      );
    });
    const stale = await deletionRequest(user, {
      password: 'wrong',
      confirm: 'wrong',
    });
    expect(stale.status).toBe(403);
    expect((stale.body as { error: { code: string } }).error.code).toBe('REAUTH_REQUIRED');

    const state = await deletionState(user.userId);
    expect(state.requestedAt).toBeNull();
    expect(state.effectiveAt).toBeNull();
    expect(state.activeSessions).toBe(1);
    expect(state.activeCodes).toBe(10);

    // Reauthenticate (rotates token in place) and then succeed.
    const fresh = await reauthenticate(server, config, user, user.password);
    const success = await deletionRequest(fresh, {
      password: user.password,
      confirm: DELETION_CONFIRM,
    });
    expect(success.status).toBe(202);
    const after = await deletionState(user.userId);
    expect(after.requestedAt).toBeInstanceOf(Date);
    expect(after.activeSessions).toBe(0);
  });

  it('rate limits deletion requests to 3 per user per hour with 429, Retry-After and no increment while blocked', async () => {
    const user = await signupUser(server, config);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await deletionRequest(user, {
        password: 'wrong password attempt',
        confirm: DELETION_CONFIRM,
      });
      expect(response.status).toBe(401);
    }
    const blocked = await deletionRequest(user, {
      password: user.password,
      confirm: DELETION_CONFIRM,
    });
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(String(blocked.headers['retry-after'] ?? '')).toMatch(/^[0-9]+$/);

    const rows = await ownerQuery<{
      scope: string;
      count: number;
      blocked_until: Date | null;
    }>(
      `SELECT scope, count, blocked_until FROM auth_rate_limits
        WHERE scope = 'profile.deletion.user.hour'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.count).toBe(3);
    expect(rows[0]?.blocked_until).toBeNull();

    const again = await deletionRequest(user, {
      password: user.password,
      confirm: DELETION_CONFIRM,
    });
    expect(again.status).toBe(429);
    const rowsAfter = await ownerQuery<{ count: number }>(
      `SELECT count FROM auth_rate_limits WHERE scope = 'profile.deletion.user.hour'`,
    );
    expect(rowsAfter[0]?.count).toBe(3);
    const state = await deletionState(user.userId);
    expect(state.requestedAt).toBeNull();
    expect(state.activeSessions).toBe(1);

    // Another user has an independent per-user bucket.
    const other = await signupUser(server, config);
    const otherAttempt = await deletionRequest(other, {
      password: 'wrong password attempt',
      confirm: DELETION_CONFIRM,
    });
    expect(otherAttempt.status).toBe(401);
  });

  it('honours an env-configured deletion limit override', async () => {
    process.env['PROFILE_DELETION_USER_LIMIT_PER_HOUR'] = '1';
    const small = await createIdentityTestApp();
    try {
      await resetIdentityTestState();
      const user = await signupUser(small.server, small.config);
      const first = await request(small.server)
        .post('/api/v1/profile/deletion')
        .set('Origin', small.config.appOrigin)
        .set('Cookie', user.cookie)
        .set('X-CSRF-Token', user.csrf)
        .send({ password: 'wrong password', confirm: DELETION_CONFIRM });
      expect(first.status).toBe(401);
      const blocked = await request(small.server)
        .post('/api/v1/profile/deletion')
        .set('Origin', small.config.appOrigin)
        .set('Cookie', user.cookie)
        .set('X-CSRF-Token', user.csrf)
        .send({ password: user.password, confirm: DELETION_CONFIRM });
      expect(blocked.status).toBe(429);
      const rows = await ownerQuery<{ count: number }>(
        `SELECT count FROM auth_rate_limits WHERE scope = 'profile.deletion.user.hour'`,
      );
      expect(rows.map((row) => row.count)).toEqual([1]);
    } finally {
      await small.close();
      delete process.env['PROFILE_DELETION_USER_LIMIT_PER_HOUR'];
    }
  });

  it('sign-in during grace cancels deletion, cancels a pending device reset, issues fresh codes, and post-grace sign-in is 423', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const reset = await request(server)
      .post('/api/v1/auth/device-reset')
      .set('Origin', config.appOrigin)
      .set('Cookie', device.cookie);
    expect(reset.status).toBe(202);
    const resetId = (
      await ownerQuery<{ id: string }>(
        "SELECT id::text AS id FROM device_reset_requests WHERE user_id = $1 AND status = 'PENDING'",
        [user.userId],
      )
    )[0]?.id as string;

    const scheduled = await deletionRequest(user, {
      password: user.password,
      confirm: DELETION_CONFIRM,
    });
    expect(scheduled.status).toBe(202);
    expect((await deletionState(user.userId)).activeSessions).toBe(0);

    const signInResponse = await signin(server, config, user.username, user.password);
    expect(signInResponse.status).toBe(200);
    const body = signInResponse.body as {
      deletionCancelled: boolean;
      recoveryCodes: string[] | null;
      csrfToken: string;
    };
    expect(body.deletionCancelled).toBe(true);
    expect(body.recoveryCodes).toHaveLength(10);
    for (const code of body.recoveryCodes ?? []) {
      expect(user.recoveryCodes).not.toContain(code);
    }
    const sessionSetCookie = findSetCookie(signInResponse, '__Host-seer_session');
    expect(sessionSetCookie).toBeDefined();
    const newCookie = `__Host-seer_session=${cookieValue(sessionSetCookie as string)}`;

    const afterCancel = await deletionState(user.userId);
    expect(afterCancel.requestedAt).toBeNull();
    expect(afterCancel.effectiveAt).toBeNull();
    expect(afterCancel.activeSessions).toBe(1);
    expect(afterCancel.activeDevices).toBe(0);
    expect(afterCancel.activeCodes).toBe(10);
    const storedNewCodes = await ownerQuery<{ code_hash: Buffer }>(
      `SELECT code_hash FROM recovery_codes
        WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
      [user.userId],
    );
    const expectedHashes = (body.recoveryCodes ?? [])
      .map((code) => hashRecoveryCode(code, config.recoveryPepper).toString('hex'))
      .sort();
    expect(
      storedNewCodes.map((row) => row.code_hash.toString('hex')).sort(),
    ).toEqual(expectedHashes);

    const resetRow = await ownerQuery<{
      status: string;
      cancel_reason: string | null;
      cancelled_by_session_id: string | null;
    }>(
      `SELECT status, cancel_reason, cancelled_by_session_id::text AS cancelled_by_session_id
         FROM device_reset_requests WHERE id = $1`,
      [resetId],
    );
    expect(resetRow[0]).toEqual({
      status: 'CANCELLED',
      cancel_reason: 'PASSWORD_SIGNIN',
      cancelled_by_session_id: null,
    });
    const signinAudits = await auditRowsForRequest(
      signInResponse.headers['x-request-id'] as string,
    );
    expect(signinAudits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'privacy.deletion.cancel',
          target_type: 'user',
          actor_id: user.userId,
          target_id: user.userId,
          metadata: { reason_code: 'PASSWORD_SIGNIN' },
        }),
        expect.objectContaining({
          action: 'auth.device_reset.cancel',
          target_type: 'device_reset_request',
          target_id: resetId,
          metadata: { reason_code: 'PASSWORD_SIGNIN' },
        }),
        expect.objectContaining({ action: 'auth.signin.success' }),
      ]),
    );

    // Old revoked recovery codes are gone; the fresh set is usable (checked via hash above).
    const oldRecovery = await request(server)
      .post('/api/v1/auth/recovery')
      .set('Origin', config.appOrigin)
      .send({
        username: user.username,
        recoveryCode: user.recoveryCodes[0],
        newPassword: NEW_PASSWORD,
      });
    expect(oldRecovery.status).toBe(401);

    // Post-grace: simulate the effective time passing on an active profile, then sign-in is 423.
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = now() - interval '31 days',
                deletion_effective_at = now() - interval '1 day'
          WHERE id = $1`,
        [user.userId],
      );
    });
    const codesBefore = await deletionState(user.userId);
    const suspended = await signin(server, config, user.username, user.password);
    expect(suspended.status).toBe(423);
    expect((suspended.body as { error: { code: string } }).error.code).toBe('PROFILE_SUSPENDED');
    const codesAfter = await deletionState(user.userId);
    expect(codesAfter).toEqual(codesBefore);
    expect(codesAfter.activeCodes).toBe(10);

    // The session issued after cancellation is also rejected once the grace period has ended.
    const sessionAfterGrace = await request(server)
      .get('/api/v1/session')
      .set('Cookie', newCookie);
    expect(sessionAfterGrace.status).toBe(423);
    expect((sessionAfterGrace.body as { error: { code: string } }).error.code).toBe(
      'PROFILE_SUSPENDED',
    );
  });
});
