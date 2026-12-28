import { jest } from '@jest/globals';
import type { Server } from 'node:http';
import request from 'supertest';
import { hashRecoveryCode, hashToken } from '../../src/crypto/index.js';
import { rateLimitScopeKeyHash } from '../../src/ratelimit/index.js';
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
  insertSessionFixture,
  ownerQuery,
  reauthenticate,
  type TrustedDeviceFixture,
} from './m6-helpers.js';

jest.setTimeout(180_000);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NEW_PASSWORD = 'second quiet river lantern 7913';
const HOUR_MS = 3_600_000;
const WAIT_MS = 48 * HOUR_MS;
const WINDOW_MS = 7 * 24 * HOUR_MS;

describe('trusted devices and device-reset state machine (PostgreSQL 16, booted Nest app)', () => {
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

  function devicePost(
    path: string,
    device: TrustedDeviceFixture | string,
    body?: Record<string, unknown>,
  ): request.Test {
    const cookie = typeof device === 'string' ? device : device.cookie;
    const req = request(server)
      .post(path)
      .set('Origin', config.appOrigin)
      .set('Cookie', cookie);
    if (body !== undefined) req.send(body);
    return req;
  }

  function deviceGet(path: string, device: TrustedDeviceFixture | string): request.Test {
    const cookie = typeof device === 'string' ? device : device.cookie;
    return request(server).get(path).set('Cookie', cookie);
  }

  async function requestReset(device: TrustedDeviceFixture): Promise<request.Response> {
    return devicePost('/api/v1/auth/device-reset', device);
  }

  async function sessionRequest(
    method: 'get' | 'post' | 'delete',
    path: string,
    user: Pick<SignedUpUser, 'cookie' | 'csrf'>,
    body?: Record<string, unknown>,
  ): Promise<request.Response> {
    const req = request(server)[method](path)
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie);
    if (method !== 'get') req.set('X-CSRF-Token', user.csrf);
    if (body !== undefined) req.send(body);
    return req;
  }

  // Time manipulation in this harness: the guard_device_reset trigger rejects any UPDATE that
  // leaves a request PENDING (only transitions to COMPLETED/CANCELLED/EXPIRED are allowed), so a
  // pending request at an older virtual time is seeded with an owner INSERT using the schema's
  // own created_at/effective_at/expires_at constraints, mirroring the M1 identity fixtures.
  async function insertPendingReset(
    userId: string,
    deviceId: string,
    ageSql: string,
  ): Promise<string> {
    return withOwnerClient(async (client) => {
      const result = await client.query<{ id: string }>(
        `INSERT INTO device_reset_requests
           (user_id, device_id, status, created_at, effective_at, expires_at)
         VALUES ($1, $2, 'PENDING', ${ageSql},
                 (${ageSql}) + interval '48 hours',
                 (${ageSql}) + interval '48 hours' + interval '7 days')
         RETURNING id::text AS id`,
        [userId, deviceId],
      );
      return result.rows[0]?.id as string;
    });
  }

  async function deleteResets(userId: string): Promise<void> {
    await withOwnerClient(async (client) => {
      await client.query('DELETE FROM device_reset_requests WHERE user_id = $1', [userId]);
    });
  }

  async function passwordAndCredentialSnapshot(userId: string): Promise<{
    passwordHash: string;
    activeSessions: number;
    activeDevices: number;
    activeCodeHashes: string[];
    resetStatus: string | null;
  }> {
    return withOwnerClient(async (client) => {
      const user = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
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
      const codes = await client.query<{ code_hash: Buffer }>(
        `SELECT code_hash FROM recovery_codes
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL ORDER BY id`,
        [userId],
      );
      const reset = await client.query<{ status: string }>(
        `SELECT status FROM device_reset_requests
          WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [userId],
      );
      return {
        passwordHash: user.rows[0]?.password_hash as string,
        activeSessions: sessions.rows[0]?.count ?? 0,
        activeDevices: devices.rows[0]?.count ?? 0,
        activeCodeHashes: codes.rows.map((row) => row.code_hash.toString('hex')),
        resetStatus: reset.rows[0]?.status ?? null,
      };
    });
  }

  it('POST /trusted-devices stores only the token hash, sets the 90-day device cookie, audits and lists current', async () => {
    const user = await signupUser(server, config);
    const before = Date.now();
    const created = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    expect(created.device).toMatchObject({
      name: 'Phone',
      platform: 'iOS',
      current: true,
    });
    expect(created.device.id).toMatch(UUID_REGEX);
    expect(created.setCookie).toContain('__Host-seer_device=');
    expect(created.setCookie).toContain('Max-Age=7776000');
    expect(created.setCookie).toContain('Path=/');
    expect(created.setCookie).toContain('Secure');
    expect(created.setCookie).toContain('HttpOnly');
    expect(created.setCookie).toContain('SameSite=Lax');
    expect(created.setCookie).not.toContain('Domain=');
    expect(Date.parse(created.device.expiresAt) - Date.parse(created.device.lastUsedAt)).toBe(
      90 * 86_400_000,
    );
    expect(Date.parse(created.device.lastUsedAt)).toBeGreaterThanOrEqual(before - 5_000);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const rows = await ownerQuery<{
      user_id: string;
      name: string;
      platform: string;
      token_hash: Buffer;
      revoked_at: Date | null;
      lifetime_ms: number;
    }>(
      `SELECT user_id::text AS user_id, name, platform, token_hash, revoked_at,
              EXTRACT(EPOCH FROM (expires_at - created_at)) * 1000 AS lifetime_ms
         FROM trusted_devices WHERE id = $1`,
      [created.device.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.user_id).toBe(user.userId);
    expect(rows[0]?.name).toBe('Phone');
    expect(rows[0]?.platform).toBe('iOS');
    expect(rows[0]?.revoked_at).toBeNull();
    expect(rows[0]?.token_hash.equals(hashToken(created.token))).toBe(true);
    expect(rows[0]?.token_hash.equals(Buffer.from(created.token, 'utf8'))).toBe(false);
    expect(Number(rows[0]?.lifetime_ms)).toBe(90 * 86_400_000);

    const audits = await ownerQuery<{
      action: string;
      target_type: string;
      target_id: string;
    }>(
      `SELECT action, target_type, target_id::text AS target_id
         FROM audit_events
        WHERE actor_id = $1 AND action = 'auth.trusted_device.create'`,
      [user.userId],
    );
    expect(audits).toEqual([
      expect.objectContaining({
        action: 'auth.trusted_device.create',
        target_type: 'trusted_device',
        target_id: created.device.id,
      }),
    ]);
    const metadata = await ownerQuery<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE actor_id = $1 AND action = 'auth.trusted_device.create'`,
      [user.userId],
    );
    expect(metadata[0]?.metadata).toEqual({ scope: 'trusted_device' });

    const listed = await request(server)
      .get('/api/v1/trusted-devices')
      .set('Cookie', `${user.cookie}; ${created.cookie}`);
    expect(listed.status).toBe(200);
    const items = (listed.body as { items: Array<Record<string, unknown>> }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: created.device.id,
      name: 'Phone',
      platform: 'iOS',
      current: true,
    });

    // Existing M1 revoke route still audits auth.trusted_device.revoke and clears the cookie.
    const revoked = await sessionRequest(
      'delete',
      `/api/v1/trusted-devices/${created.device.id}`,
      { cookie: `${user.cookie}; ${created.cookie}`, csrf: user.csrf },
    );
    expect(revoked.status).toBe(204);
    expect(findSetCookie(revoked, '__Host-seer_device')).toContain('Max-Age=0');
    const revokeAudits = await auditRowsForRequest(
      revoked.headers['x-request-id'] as string,
    );
    expect(revokeAudits).toEqual([
      expect.objectContaining({
        action: 'auth.trusted_device.revoke',
        target_type: 'trusted_device',
        target_id: created.device.id,
        actor_id: user.userId,
      }),
    ]);
  });

  it('requires recent password entry for POST /trusted-devices and validates DeviceCreate', async () => {
    const user = await signupUser(server, config);
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE sessions SET reauthenticated_at = now() - interval '16 minutes'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.userId],
      );
    });
    const stale = await sessionRequest('post', '/api/v1/trusted-devices', user, {
      name: 'Phone',
      platform: 'iOS',
    });
    expect(stale.status).toBe(403);
    expect((stale.body as { error: { code: string } }).error.code).toBe('REAUTH_REQUIRED');

    const rereauthed = await reauthenticate(server, config, user, user.password);
    for (const body of [
      { name: '', platform: 'iOS' },
      { name: 'x'.repeat(65), platform: 'iOS' },
      { name: 'Phone', platform: 'p'.repeat(101) },
      { name: 'Phone' },
      { name: 'Phone', platform: 'iOS', extra: true },
    ]) {
      const response = await sessionRequest(
        'post',
        '/api/v1/trusted-devices',
        rereauthed,
        body,
      );
      expect(response.status).toBe(422);
      expect((response.body as { error: { code: string } }).error.code).toBe(
        'VALIDATION_FAILED',
      );
    }
    const count = await ownerQuery<{ count: number }>(
      'SELECT count(*)::int AS count FROM trusted_devices WHERE user_id = $1',
      [user.userId],
    );
    expect(count[0]?.count).toBe(0);
  });

  it('device guard rejects missing, invalid, expired and revoked cookies with 401 and clears the cookie', async () => {
    const user = await signupUser(server, config);
    const live = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const doomed = await createTrustedDevice(server, config, user, {
      name: 'Tablet',
      platform: 'Android',
    });
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE trusted_devices
            SET created_at = now() - interval '91 days',
                expires_at = now() - interval '1 day'
          WHERE id = $1`,
        [doomed.device.id],
      );
      await client.query(
        'UPDATE trusted_devices SET revoked_at = now() WHERE id = $1',
        [live.device.id],
      );
    });

    const cases: Array<{ cookie?: string }> = [
      {},
      { cookie: '__Host-seer_device=not-a-real-token' },
      { cookie: live.cookie },
      { cookie: doomed.cookie },
    ];
    for (const { cookie } of cases) {
      const req = request(server).get('/api/v1/auth/device-reset');
      if (cookie !== undefined) req.set('Cookie', cookie);
      const response = await req;
      expect(response.status).toBe(401);
      expect((response.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
      expect(findSetCookie(response, '__Host-seer_device')).toContain('Max-Age=0');
    }
    expect((await deviceGet('/api/v1/auth/device-reset', live)).status).toBe(401);
  });

  it('trigger guards enforce 48h/7d timing and one PENDING per user; request returns the existing pending with 202', async () => {
    const user = await signupUser(server, config);
    const deviceA = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const deviceB = await createTrustedDevice(server, config, user, {
      name: 'Laptop',
      platform: 'macOS',
    });

    // Trigger constraints: wrong effectiveAt (SE104) and wrong expiresAt (SE105).
    const triggerUser = await signupUser(server, config);
    const triggerDevice = await createTrustedDevice(server, config, triggerUser, {
      name: 'Phone',
      platform: 'iOS',
    });
    await expect(
      withOwnerClient((client) =>
        client.query(
          `INSERT INTO device_reset_requests
             (user_id, device_id, status, created_at, effective_at, expires_at)
           VALUES ($1, $2, 'PENDING', now(), now() + interval '1 hour',
                   now() + interval '1 hour' + interval '7 days')`,
          [triggerUser.userId, triggerDevice.device.id],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SE104' });
    await expect(
      withOwnerClient((client) =>
        client.query(
          `INSERT INTO device_reset_requests
             (user_id, device_id, status, created_at, effective_at, expires_at)
           VALUES ($1, $2, 'PENDING', now(), now() + interval '48 hours',
                   now() + interval '48 hours' + interval '1 day')`,
          [triggerUser.userId, triggerDevice.device.id],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SE105' });

    const firstRequest = await requestReset(deviceA);
    expect(firstRequest.status).toBe(202);
    const firstBody = firstRequest.body as {
      status: string;
      requestedAt: string;
      effectiveAt: string;
      expiresAt: string;
    };
    expect(firstBody.status).toBe('PENDING');
    expect(Date.parse(firstBody.effectiveAt) - Date.parse(firstBody.requestedAt)).toBe(WAIT_MS);
    expect(Date.parse(firstBody.expiresAt) - Date.parse(firstBody.effectiveAt)).toBe(WINDOW_MS);

    const rows = await ownerQuery<{
      id: string;
      user_id: string;
      device_id: string;
      status: string;
      cancel_reason: string | null;
    }>(
      `SELECT id::text AS id, user_id::text AS user_id, device_id::text AS device_id,
              status, cancel_reason
         FROM device_reset_requests WHERE user_id = $1`,
      [user.userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: user.userId,
      device_id: deviceA.device.id,
      status: 'PENDING',
      cancel_reason: null,
    });
    const resetId = rows[0]?.id as string;

    // A second request from any device returns the same pending request and writes nothing.
    const secondFromA = await requestReset(deviceA);
    expect(secondFromA.status).toBe(202);
    expect(secondFromA.body).toEqual(firstBody);
    const secondFromB = await requestReset(deviceB);
    expect(secondFromB.status).toBe(202);
    expect(secondFromB.body).toEqual(firstBody);
    const listed = await deviceGet('/api/v1/auth/device-reset', deviceB);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual(firstBody);

    const countRows = await ownerQuery<{ count: number }>(
      'SELECT count(*)::int AS count FROM device_reset_requests WHERE user_id = $1',
      [user.userId],
    );
    expect(countRows[0]?.count).toBe(1);
    const requestAudits = await ownerQuery<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_id = $1 AND action = 'auth.device_reset.request'`,
      [user.userId],
    );
    expect(requestAudits[0]?.count).toBe(1);
    const audit = await auditRowsForRequest(firstRequest.headers['x-request-id'] as string);
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'auth.device_reset.request',
        target_type: 'device_reset_request',
        target_id: resetId,
        actor_id: user.userId,
        outcome: 'SUCCESS',
        metadata: { scope: 'device_reset' },
      }),
    ]);

    // SessionView carries the pending reset banner.
    const session = await request(server)
      .get('/api/v1/session')
      .set('Cookie', user.cookie);
    expect(session.status).toBe(200);
    expect((session.body as { pendingDeviceReset: unknown }).pendingDeviceReset).toEqual(
      firstBody,
    );

    // One-open partial unique index: a direct valid second PENDING insert is rejected.
    await expect(
      withOwnerClient((client) =>
        client.query(
          `INSERT INTO device_reset_requests
             (user_id, device_id, status, created_at, effective_at, expires_at)
           VALUES ($1, $2, 'PENDING', now(), now() + interval '48 hours',
                   now() + interval '48 hours' + interval '7 days')`,
          [user.userId, deviceB.device.id],
        ),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'one_open_device_reset' });
  });

  it('complete enforces gate order, password rule and leaves state untouched on failure', async () => {
    const user = await signupUser(server, config);
    const device1 = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const device2 = await createTrustedDevice(server, config, user, {
      name: 'Laptop',
      platform: 'macOS',
    });
    const created = await requestReset(device1);
    expect(created.status).toBe(202);
    const untouched = await passwordAndCredentialSnapshot(user.userId);

    // Before effectiveAt -> 409 RESET_NOT_READY (password policy not evaluated for a gated fail).
    const early = await devicePost('/api/v1/auth/device-reset/complete', device1, {
      newPassword: NEW_PASSWORD,
    });
    expect(early.status).toBe(409);
    expect((early.body as { error: { code: string } }).error.code).toBe('RESET_NOT_READY');

    // Wrong device checked before timing -> 403 DEVICE_MISMATCH even though also too early.
    const wrongEarly = await devicePost('/api/v1/auth/device-reset/complete', device2, {
      newPassword: NEW_PASSWORD,
    });
    expect(wrongEarly.status).toBe(403);
    expect((wrongEarly.body as { error: { code: string } }).error.code).toBe('DEVICE_MISMATCH');

    // Replace the fresh pending row with a version effective 49 hours ago (seed fixture).
    await deleteResets(user.userId);
    const readyId = await insertPendingReset(
      user.userId,
      device1.device.id,
      `now() - interval '49 hours'`,
    );
    expect(readyId).toMatch(UUID_REGEX);
    expect(await passwordAndCredentialSnapshot(user.userId)).toEqual(untouched);

    // Wrong device with a ready request -> still 403 and no writes.
    const wrongReady = await devicePost('/api/v1/auth/device-reset/complete', device2, {
      newPassword: NEW_PASSWORD,
    });
    expect(wrongReady.status).toBe(403);
    expect((wrongReady.body as { error: { code: string } }).error.code).toBe('DEVICE_MISMATCH');

    // D1 password policy failure -> 422 on newPassword, nothing written.
    const weakPassword = `contains ${user.username} in this password`;
    const weak = await devicePost('/api/v1/auth/device-reset/complete', device1, {
      newPassword: weakPassword,
    });
    expect(weak.status).toBe(422);
    const weakBody = weak.body as {
      error: { code: string; fields: Array<{ path: string; code: string }> };
    };
    expect(weakBody.error.code).toBe('VALIDATION_FAILED');
    expect(weakBody.error.fields[0]?.path).toBe('newPassword');
    expect(weakBody.error.fields[0]?.code).toBe('PASSWORD_CONTAINS_USERNAME');
    expect(JSON.stringify(weakBody)).not.toContain(weakPassword);

    expect(await passwordAndCredentialSnapshot(user.userId)).toEqual(untouched);
    const completeAudits = await ownerQuery<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_id = $1 AND action = 'auth.device_reset.complete'`,
      [user.userId],
    );
    expect(completeAudits[0]?.count).toBe(0);

    // A fresh user with no request gets 409 RESET_NOT_PENDING with no credential changes.
    const noRequestUser = await signupUser(server, config);
    const noRequestDevice = await createTrustedDevice(server, config, noRequestUser, {
      name: 'Phone',
      platform: 'iOS',
    });
    const noPending = await devicePost(
      '/api/v1/auth/device-reset/complete',
      noRequestDevice,
      { newPassword: NEW_PASSWORD },
    );
    expect(noPending.status).toBe(409);
    expect((noPending.body as { error: { code: string } }).error.code).toBe(
      'RESET_NOT_PENDING',
    );
  });

  it('expired completion lazily marks EXPIRED, audits, hides the banner and allows a new request', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const resetId = await insertPendingReset(
      user.userId,
      device.device.id,
      `now() - interval '10 days'`,
    );

    const expired = await devicePost('/api/v1/auth/device-reset/complete', device, {
      newPassword: NEW_PASSWORD,
    });
    expect(expired.status).toBe(409);
    expect((expired.body as { error: { code: string } }).error.code).toBe('RESET_EXPIRED');
    const expiredRows = await ownerQuery<{ status: string }>(
      'SELECT status FROM device_reset_requests WHERE id = $1',
      [resetId],
    );
    expect(expiredRows[0]?.status).toBe('EXPIRED');
    const expireAudit = await auditRowsForRequest(
      expired.headers['x-request-id'] as string,
    );
    expect(expireAudit).toEqual([
      expect.objectContaining({
        action: 'auth.device_reset.expire',
        target_type: 'device_reset_request',
        target_id: resetId,
        actor_id: user.userId,
        metadata: { scope: 'device_reset' },
      }),
    ]);

    const fetched = await deviceGet('/api/v1/auth/device-reset', device);
    expect(fetched.status).toBe(200);
    expect((fetched.body as { status: string }).status).toBe('EXPIRED');
    const banner = await request(server).get('/api/v1/session').set('Cookie', user.cookie);
    expect((banner.body as { pendingDeviceReset: unknown }).pendingDeviceReset).toBeNull();

    // A new request is allowed once the old one is EXPIRED.
    const next = await requestReset(device);
    expect(next.status).toBe(202);
    const nextBody = next.body as {
      status: string;
      requestedAt: string;
      effectiveAt: string;
      expiresAt: string;
    };
    expect(nextBody.status).toBe('PENDING');
    expect(Date.parse(nextBody.effectiveAt) - Date.parse(nextBody.requestedAt)).toBe(WAIT_MS);
    expect(Date.parse(nextBody.expiresAt) - Date.parse(nextBody.effectiveAt)).toBe(WINDOW_MS);
    const rows = await ownerQuery<{ status: string }>(
      'SELECT status FROM device_reset_requests WHERE user_id = $1 ORDER BY created_at',
      [user.userId],
    );
    expect(rows.map((row) => row.status)).toEqual(['EXPIRED', 'PENDING']);
    const newBanner = await request(server)
      .get('/api/v1/session')
      .set('Cookie', user.cookie);
    expect((newBanner.body as { pendingDeviceReset: unknown }).pendingDeviceReset).toEqual(
      nextBody,
    );
  });

  it('successful completion updates password, completes request, revokes all credentials, rotates codes, clears cookies and audits', async () => {
    const user = await signupUser(server, config);
    const device1 = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const device2 = await createTrustedDevice(server, config, user, {
      name: 'Laptop',
      platform: 'macOS',
    });
    const secondSignin = await signin(server, config, user.username, user.password);
    expect(secondSignin.status).toBe(200);
    const secondCsrf = (secondSignin.body as { csrfToken: string }).csrfToken;
    const secondSessionCookie = `__Host-seer_session=${cookieValue(
      findSetCookie(secondSignin, '__Host-seer_session') as string,
    )}`;
    void secondCsrf;

    const resetId = await insertPendingReset(
      user.userId,
      device1.device.id,
      `now() - interval '49 hours'`,
    );

    const before = await passwordAndCredentialSnapshot(user.userId);
    expect(before.activeSessions).toBeGreaterThanOrEqual(2);
    expect(before.activeDevices).toBe(2);
    expect(before.activeCodeHashes).toHaveLength(10);

    const completed = await devicePost('/api/v1/auth/device-reset/complete', device1, {
      newPassword: NEW_PASSWORD,
    });
    expect(completed.status).toBe(200);
    const body = completed.body as { recoveryCodes: string[] };
    expect(Object.keys(body)).toEqual(['recoveryCodes']);
    expect(body.recoveryCodes).toHaveLength(10);
    expect(new Set(body.recoveryCodes).size).toBe(10);
    const setCookies = getSetCookies(completed);
    const clearedSession = setCookies.find((value) =>
      value.startsWith('__Host-seer_session=;'),
    );
    const clearedDevice = setCookies.find((value) =>
      value.startsWith('__Host-seer_device=;'),
    );
    for (const header of [clearedSession, clearedDevice]) {
      expect(header).toBeDefined();
      expect(header).toContain('Max-Age=0');
      expect(header).toContain('Path=/');
      expect(header).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      expect(header).toContain('Secure');
      expect(header).toContain('HttpOnly');
      expect(header).toContain('SameSite=Lax');
    }

    const audit = await auditRowsForRequest(completed.headers['x-request-id'] as string);
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'auth.device_reset.complete',
        target_type: 'device_reset_request',
        target_id: resetId,
        actor_id: user.userId,
        outcome: 'SUCCESS',
        metadata: { scope: 'device_reset' },
      }),
    ]);

    const after = await passwordAndCredentialSnapshot(user.userId);
    expect(after.passwordHash).not.toBe(before.passwordHash);
    expect(after.activeSessions).toBe(0);
    expect(after.activeDevices).toBe(0);
    expect(after.resetStatus).toBe('COMPLETED');
    expect(after.activeCodeHashes).toHaveLength(10);
    for (const oldHash of before.activeCodeHashes) {
      expect(after.activeCodeHashes).not.toContain(oldHash);
    }
    const expectedNewHashes = body.recoveryCodes
      .map((code) => hashRecoveryCode(code, config.recoveryPepper).toString('hex'))
      .sort();
    expect([...after.activeCodeHashes].sort()).toEqual(expectedNewHashes);
    for (const code of body.recoveryCodes) {
      expect(user.recoveryCodes).not.toContain(code);
    }

    const row = await ownerQuery<{ status: string; completed_at: Date | null }>(
      'SELECT status, completed_at FROM device_reset_requests WHERE id = $1',
      [resetId],
    );
    expect(row[0]?.status).toBe('COMPLETED');
    expect(row[0]?.completed_at).toBeInstanceOf(Date);

    // Every session and device (including the caller) is revoked and cannot authenticate.
    expect((await sessionRequest('get', '/api/v1/session', user)).status).toBe(401);
    expect(
      (await request(server).get('/api/v1/session').set('Cookie', secondSessionCookie)).status,
    ).toBe(401);
    const deviceUse = await deviceGet('/api/v1/auth/device-reset', device1);
    expect(deviceUse.status).toBe(401);
    expect(findSetCookie(deviceUse, '__Host-seer_device')).toContain('Max-Age=0');
    const device2Use = await deviceGet('/api/v1/auth/device-reset', device2);
    expect(device2Use.status).toBe(401);

    // Old password no longer signs in; the new one does.
    const oldSignin = await signin(server, config, user.username, user.password);
    expect(oldSignin.status).toBe(401);
    const newSignin = await signin(server, config, user.username, NEW_PASSWORD);
    expect(newSignin.status).toBe(200);
  });

  it('slides trusted-device expiry on device-authenticated use and reissues the 90-day cookie', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const seeded = await withOwnerClient(async (client) => {
      const result = await client.query<{
        created_at: Date;
        last_used_at: Date;
        expires_at: Date;
      }>(
        `UPDATE trusted_devices
            SET created_at = now() - interval '89 days',
                expires_at = now() + interval '1 day'
          WHERE id = $1
        RETURNING created_at, last_used_at, expires_at`,
        [device.device.id],
      );
      return result.rows[0] as {
        created_at: Date;
        last_used_at: Date;
        expires_at: Date;
      };
    });
    expect(seeded.expires_at.getTime() - seeded.created_at.getTime()).toBe(90 * 86_400_000);

    // Session-authenticated GET /trusted-devices only marks current; it does not slide expiry.
    const listed = await request(server)
      .get('/api/v1/trusted-devices')
      .set('Cookie', `${user.cookie}; ${device.cookie}`);
    expect(listed.status).toBe(200);
    const afterList = await ownerQuery<{ expires_at: Date; last_used_at: Date }>(
      'SELECT expires_at, last_used_at FROM trusted_devices WHERE id = $1',
      [device.device.id],
    );
    expect(afterList[0]?.expires_at.getTime()).toBe(seeded.expires_at.getTime());
    expect(afterList[0]?.last_used_at.getTime()).toBe(seeded.last_used_at.getTime());

    // A device-cookie-authenticated request slides last_used_at and expires_at to ~now + 90 days.
    const started = Date.now();
    const used = await devicePost('/api/v1/auth/device-reset', device);
    expect(used.status).toBe(202);
    const reissued = findSetCookie(used, '__Host-seer_device') as string | undefined;
    expect(reissued).toBeDefined();
    expect(reissued).toContain(`__Host-seer_device=${device.token};`);
    expect(reissued).toContain('Max-Age=7776000');
    expect(reissued).toContain('Path=/');
    expect(reissued).toContain('Secure');
    expect(reissued).toContain('HttpOnly');
    expect(reissued).toContain('SameSite=Lax');
    expect(reissued).not.toContain('Domain=');

    const rows = await ownerQuery<{ expires_at: Date; last_used_at: Date; created_at: Date }>(
      'SELECT created_at, last_used_at, expires_at FROM trusted_devices WHERE id = $1',
      [device.device.id],
    );
    const row = rows[0] as { expires_at: Date; last_used_at: Date; created_at: Date };
    const expectedExpiry = started + 90 * 86_400_000;
    expect(row.expires_at.getTime()).toBeGreaterThan(seeded.expires_at.getTime());
    expect(Math.abs(row.expires_at.getTime() - expectedExpiry)).toBeLessThan(10_000);
    expect(Math.abs(row.last_used_at.getTime() - started)).toBeLessThan(10_000);
    // The slide keeps the schema CHECK (expires_at > created_at) satisfied.
    expect(row.expires_at.getTime()).toBeGreaterThan(row.created_at.getTime());

    // GET /auth/device-reset is also a device-authenticated path and reissues the cookie.
    const fetched = await deviceGet('/api/v1/auth/device-reset', device);
    expect(fetched.status).toBe(200);
    expect(findSetCookie(fetched, '__Host-seer_device')).toContain('Max-Age=7776000');
  });

  it('rejects an expired unused device cookie with 401 and does not slide its expiry', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    const seeded = await withOwnerClient(async (client) => {
      const result = await client.query<{
        created_at: Date;
        last_used_at: Date;
        expires_at: Date;
      }>(
        `UPDATE trusted_devices
            SET created_at = now() - interval '91 days',
                expires_at = (now() - interval '91 days') + interval '90 days'
          WHERE id = $1
        RETURNING created_at, last_used_at, expires_at`,
        [device.device.id],
      );
      return result.rows[0] as {
        created_at: Date;
        last_used_at: Date;
        expires_at: Date;
      };
    });
    expect(seeded.expires_at.getTime() - seeded.created_at.getTime()).toBe(90 * 86_400_000);

    const rejected = await deviceGet('/api/v1/auth/device-reset', device);
    expect(rejected.status).toBe(401);
    expect((rejected.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
    expect(findSetCookie(rejected, '__Host-seer_device')).toContain('Max-Age=0');

    const rows = await ownerQuery<{ expires_at: Date; last_used_at: Date }>(
      'SELECT expires_at, last_used_at FROM trusted_devices WHERE id = $1',
      [device.device.id],
    );
    expect(rows[0]?.expires_at.getTime()).toBe(seeded.expires_at.getTime());
    expect(rows[0]?.last_used_at.getTime()).toBe(seeded.last_used_at.getTime());
  });

  it('ignores Idempotency-Key on POST /auth/device-reset/complete (no replay header, no idempotency rows)', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    await insertPendingReset(user.userId, device.device.id, `now() - interval '49 hours'`);

    const completed = await request(server)
      .post('/api/v1/auth/device-reset/complete')
      .set('Origin', config.appOrigin)
      .set('Cookie', device.cookie)
      .set('Idempotency-Key', 'ABCDEFGHIJKLMNOPQRSTUV')
      .send({ newPassword: NEW_PASSWORD });
    expect(completed.status).toBe(200);
    expect(completed.headers['idempotency-replayed']).toBeUndefined();
    expect((completed.body as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);

    const idempotencyRows = await ownerQuery<{ count: number }>(
      'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1',
      [user.userId],
    );
    expect(idempotencyRows[0]?.count).toBe(0);
  });

  it('cancels a pending reset via an older reauthenticated session, password sign-in and recovery-code use', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });

    // 1. Older reauthenticated session cancellation (REAUTH_SESSION).
    const created = await requestReset(device);
    expect(created.status).toBe(202);
    const firstReset = (
      await ownerQuery<{ id: string }>(
        "SELECT id::text AS id FROM device_reset_requests WHERE user_id = $1 AND status = 'PENDING'",
        [user.userId],
      )
    )[0]?.id as string;
    const sessionId = (
      await ownerQuery<{ id: string }>(
        `SELECT id::text AS id FROM sessions
          WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
        [user.userId],
      )
    )[0]?.id as string;
    const cancelled = await sessionRequest('delete', '/api/v1/device-reset', user);
    expect(cancelled.status).toBe(204);
    const cancelledRow = await ownerQuery<{
      status: string;
      cancel_reason: string | null;
      cancelled_by_session_id: string | null;
      cancelled_at: Date | null;
    }>(
      `SELECT status, cancel_reason, cancelled_by_session_id::text AS cancelled_by_session_id,
              cancelled_at FROM device_reset_requests WHERE id = $1`,
      [firstReset],
    );
    expect(cancelledRow[0]).toMatchObject({
      status: 'CANCELLED',
      cancel_reason: 'REAUTH_SESSION',
      cancelled_by_session_id: sessionId,
    });
    expect(cancelledRow[0]?.cancelled_at).toBeInstanceOf(Date);
    const cancelAudit = await auditRowsForRequest(
      cancelled.headers['x-request-id'] as string,
    );
    expect(cancelAudit).toEqual([
      expect.objectContaining({
        action: 'auth.device_reset.cancel',
        target_type: 'device_reset_request',
        target_id: firstReset,
        actor_id: user.userId,
        outcome: 'SUCCESS',
        metadata: { reason_code: 'REAUTH_SESSION', scope: 'device_reset' },
      }),
    ]);

    // 2. Password sign-in cancellation (PASSWORD_SIGNIN).
    const second = await requestReset(device);
    expect(second.status).toBe(202);
    const secondReset = (
      await ownerQuery<{ id: string }>(
        "SELECT id::text AS id FROM device_reset_requests WHERE user_id = $1 AND status = 'PENDING'",
        [user.userId],
      )
    )[0]?.id as string;
    const signinResponse = await signin(server, config, user.username, user.password);
    expect(signinResponse.status).toBe(200);
    const signinRows = await ownerQuery<{
      status: string;
      cancel_reason: string | null;
      cancelled_by_session_id: string | null;
    }>(
      `SELECT status, cancel_reason, cancelled_by_session_id::text AS cancelled_by_session_id
         FROM device_reset_requests WHERE id = $1`,
      [secondReset],
    );
    expect(signinRows[0]).toEqual({
      status: 'CANCELLED',
      cancel_reason: 'PASSWORD_SIGNIN',
      cancelled_by_session_id: null,
    });
    const signinAudits = await auditRowsForRequest(
      signinResponse.headers['x-request-id'] as string,
    );
    expect(signinAudits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'auth.device_reset.cancel',
          target_id: secondReset,
          metadata: { reason_code: 'PASSWORD_SIGNIN' },
        }),
        expect.objectContaining({ action: 'auth.signin.success' }),
      ]),
    );

    // 3. Recovery-code cancellation (RECOVERY_CODE).
    const third = await requestReset(device);
    expect(third.status).toBe(202);
    const thirdReset = (
      await ownerQuery<{ id: string }>(
        "SELECT id::text AS id FROM device_reset_requests WHERE user_id = $1 AND status = 'PENDING'",
        [user.userId],
      )
    )[0]?.id as string;
    const recovery = await request(server)
      .post('/api/v1/auth/recovery')
      .set('Origin', config.appOrigin)
      .send({
        username: user.username,
        recoveryCode: user.recoveryCodes[0],
        newPassword: NEW_PASSWORD,
      });
    expect(recovery.status).toBe(200);
    const recoveryRows = await ownerQuery<{
      status: string;
      cancel_reason: string | null;
      cancelled_by_session_id: string | null;
    }>(
      `SELECT status, cancel_reason, cancelled_by_session_id::text AS cancelled_by_session_id
         FROM device_reset_requests WHERE id = $1`,
      [thirdReset],
    );
    expect(recoveryRows[0]).toEqual({
      status: 'CANCELLED',
      cancel_reason: 'RECOVERY_CODE',
      cancelled_by_session_id: null,
    });
    const recoveryAudits = await auditRowsForRequest(
      recovery.headers['x-request-id'] as string,
    );
    expect(recoveryAudits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'auth.device_reset.cancel',
          target_id: thirdReset,
          metadata: { reason_code: 'RECOVERY_CODE' },
        }),
        expect.objectContaining({ action: 'auth.recovery_code.use' }),
      ]),
    );
  });

  it('DELETE /device-reset rejects too-new sessions, stale reauth, revoked or missing sessions and no pending request', async () => {
    const user = await signupUser(server, config);
    const device = await createTrustedDevice(server, config, user, {
      name: 'Phone',
      platform: 'iOS',
    });
    expect((await requestReset(device)).status).toBe(202);
    const pending = await ownerQuery<{ id: string; created_at: Date }>(
      "SELECT id::text AS id, created_at FROM device_reset_requests WHERE user_id = $1 AND status = 'PENDING'",
      [user.userId],
    );
    const resetId = pending[0]?.id as string;
    const createdAt = pending[0]?.created_at as Date;
    const originalSession = await ownerQuery<{ id: string }>(
      'SELECT id::text AS id FROM sessions WHERE user_id = $1 AND revoked_at IS NULL LIMIT 1',
      [user.userId],
    );
    const sessionId = originalSession[0]?.id as string;

    // Session created after the request (too new) -> guard trigger SE112 -> 403 RESET_CANCEL_DENIED.
    const tooNew = await insertSessionFixture({
      userId: user.userId,
      config,
      createdAt: new Date(createdAt.getTime() + 1_000),
      reauthenticatedAt: new Date(),
    });
    const tooNewResponse = await sessionRequest('delete', '/api/v1/device-reset', tooNew);
    expect(tooNewResponse.status).toBe(403);
    expect((tooNewResponse.body as { error: { code: string } }).error.code).toBe(
      'RESET_CANCEL_DENIED',
    );

    // Missing session cookie -> 401 UNAUTHENTICATED.
    const missing = await request(server)
      .delete('/api/v1/device-reset')
      .set('Origin', config.appOrigin);
    expect(missing.status).toBe(401);
    expect((missing.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');

    // Revoked session -> 401 UNAUTHENTICATED.
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE sessions SET reauthenticated_at = now() - interval '16 minutes'
          WHERE id = $1 AND user_id = $2`,
        [sessionId, user.userId],
      );
      await client.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [sessionId]);
    });
    const revoked = await sessionRequest('delete', '/api/v1/device-reset', user);
    expect(revoked.status).toBe(401);
    expect((revoked.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');

    // Stale reauthentication on a live older session -> 403 REAUTH_REQUIRED.
    const staleUser = await signupUser(server, config);
    const staleDevice = await createTrustedDevice(server, config, staleUser, {
      name: 'Phone',
      platform: 'iOS',
    });
    expect((await requestReset(staleDevice)).status).toBe(202);
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE sessions SET reauthenticated_at = now() - interval '16 minutes'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [staleUser.userId],
      );
    });
    const stale = await sessionRequest('delete', '/api/v1/device-reset', staleUser);
    expect(stale.status).toBe(403);
    expect((stale.body as { error: { code: string } }).error.code).toBe('REAUTH_REQUIRED');
    const stillPending = await ownerQuery<{ status: string }>(
      'SELECT status FROM device_reset_requests WHERE user_id = $1',
      [staleUser.userId],
    );
    expect(stillPending[0]?.status).toBe('PENDING');

    // No open request -> 409 RESET_NOT_PENDING.
    const freshUser = await signupUser(server, config);
    const noPending = await sessionRequest('delete', '/api/v1/device-reset', freshUser);
    expect(noPending.status).toBe(409);
    expect((noPending.body as { error: { code: string } }).error.code).toBe(
      'RESET_NOT_PENDING',
    );
    const unchanged = await ownerQuery<{ status: string }>(
      'SELECT status FROM device_reset_requests WHERE id = $1',
      [resetId],
    );
    expect(unchanged[0]?.status).toBe('PENDING');
  });

  it('enforces device-reset request/completion buckets with 1-hour blocks and env-configured limits', async () => {
    process.env['DEVICE_RESET_DEVICE_LIMIT_PER_HOUR'] = '2';
    process.env['DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR'] = '4';
    const small = await createIdentityTestApp();
    try {
      await resetIdentityTestState();
      const user = await signupUser(small.server, small.config);
      const device1 = await createTrustedDevice(small.server, small.config, user, {
        name: 'Phone',
        platform: 'iOS',
      });
      const device2 = await createTrustedDevice(small.server, small.config, user, {
        name: 'Laptop',
        platform: 'macOS',
      });

      const post = (device: TrustedDeviceFixture) =>
        request(small.server)
          .post('/api/v1/auth/device-reset')
          .set('Origin', small.config.appOrigin)
          .set('Cookie', device.cookie);

      expect((await post(device1)).status).toBe(202);
      expect((await post(device1)).status).toBe(202);
      const deviceBlocked = await post(device1);
      expect(deviceBlocked.status).toBe(429);
      expect((deviceBlocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      expect(String(deviceBlocked.headers['retry-after'] ?? '')).toMatch(/^[0-9]+$/);

      // Address bucket still has capacity until the 4th request (blocked device did not increment).
      expect((await post(device2)).status).toBe(202);
      expect((await post(device2)).status).toBe(202);
      const addressBlocked = await post(device2);
      expect(addressBlocked.status).toBe(429);
      expect((addressBlocked.body as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );

      const deviceKey = rateLimitScopeKeyHash(
        small.config.rateLimitHmacKey,
        'auth.device_reset.device.hour',
        device1.device.id,
      );
      const addressKey = rateLimitScopeKeyHash(
        small.config.rateLimitHmacKey,
        'auth.device_reset.address.hour',
        '127.0.0.1',
      );
      const rows = await ownerQuery<{
        scope: string;
        key_hash: Buffer;
        count: number;
        blocked_until: Date | null;
      }>(
        `SELECT scope, key_hash, count, blocked_until FROM auth_rate_limits
          WHERE scope IN ('auth.device_reset.device.hour', 'auth.device_reset.address.hour')`,
      );
      const deviceRow = rows.find(
        (row) =>
          row.scope === 'auth.device_reset.device.hour' &&
          row.key_hash.equals(deviceKey),
      );
      expect(deviceRow?.count).toBe(2);
      expect(deviceRow?.blocked_until).toBeInstanceOf(Date);
      expect((deviceRow?.blocked_until?.getTime() ?? 0) - Date.now()).toBeGreaterThan(50 * 60_000);
      const addressRow = rows.find(
        (row) =>
          row.scope === 'auth.device_reset.address.hour' &&
          row.key_hash.equals(addressKey),
      );
      expect(addressRow?.count).toBe(4);
      expect(addressRow?.blocked_until).toBeInstanceOf(Date);
    } finally {
      await small.close();
      delete process.env['DEVICE_RESET_DEVICE_LIMIT_PER_HOUR'];
      delete process.env['DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR'];
    }

    // Completion shares the same device/address buckets: limit 1 makes the first completion 429.
    process.env['DEVICE_RESET_DEVICE_LIMIT_PER_HOUR'] = '1';
    process.env['DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR'] = '50';
    const shared = await createIdentityTestApp();
    try {
      await resetIdentityTestState();
      const user = await signupUser(shared.server, shared.config);
      const device = await createTrustedDevice(shared.server, shared.config, user, {
        name: 'Phone',
        platform: 'iOS',
      });
      const requested = await request(shared.server)
        .post('/api/v1/auth/device-reset')
        .set('Origin', shared.config.appOrigin)
        .set('Cookie', device.cookie);
      expect(requested.status).toBe(202);
      const complete = await request(shared.server)
        .post('/api/v1/auth/device-reset/complete')
        .set('Origin', shared.config.appOrigin)
        .set('Cookie', device.cookie)
        .send({ newPassword: NEW_PASSWORD });
      expect(complete.status).toBe(429);
      expect((complete.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      const rows = await ownerQuery<{ count: number }>(
        `SELECT count FROM auth_rate_limits WHERE scope = 'auth.device_reset.device.hour'`,
      );
      expect(rows.map((row) => row.count)).toEqual([1]);
    } finally {
      await shared.close();
      delete process.env['DEVICE_RESET_DEVICE_LIMIT_PER_HOUR'];
      delete process.env['DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR'];
    }
  });
});
