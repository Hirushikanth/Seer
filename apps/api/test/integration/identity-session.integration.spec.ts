import request from 'supertest';
import {
  deriveCsrfToken,
  hashCsrfToken,
  hashToken,
  newSessionToken,
} from '../../src/crypto/index.js';
import { rateLimitAddressHash } from '../../src/ratelimit/index.js';
import { withOwnerClient } from './helpers.js';
import {
  STRONG_PASSWORD,
  cookieValue,
  createIdentityTestApp,
  findSetCookie,
  integrationApiConfig,
  resetIdentityTestState,
  signin,
  signupUser,
  type SignedUpUser,
  type TestIdentityApp,
} from './identity-helpers.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RANDOM_UUID = '99999999-9999-4999-8999-999999999999';

describe('identity session and security API (PostgreSQL 16, booted Nest app)', () => {
  let testApp: TestIdentityApp;
  let server: TestIdentityApp['server'];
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

  function authed(
    method: 'get' | 'post' | 'delete',
    path: string,
    user: SignedUpUser,
    csrf: string = user.csrf,
  ): request.Test {
    const agent = request(server)[method](path)
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie);
    if (method !== 'get') agent.set('X-CSRF-Token', csrf);
    return agent;
  }

  it('returns SessionView and slides idle expiry while rejecting revoked/expired/absolute rows lazily', async () => {
    const user = await signupUser(server, config);
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE sessions
            SET last_seen_at = now() - interval '1 day', expires_at = now() + interval '1 day'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.userId],
      );
    });

    const response = await authed('get', '/api/v1/session', user);
    expect(response.status).toBe(200);
    const view = response.body as {
      user: { id: string; username: string };
      csrfToken: string;
      reauthenticatedUntil: string | null;
      expiresAt: string;
      pendingDeviceReset: null;
    };
    expect(Object.keys(view).sort()).toEqual([
      'csrfToken',
      'expiresAt',
      'pendingDeviceReset',
      'reauthenticatedUntil',
      'user',
    ]);
    expect(view.user).toMatchObject({ id: user.userId, username: user.username });
    expect(view.csrfToken).toBe(user.csrf);
    expect(view.csrfToken).toBe(deriveCsrfToken(config.sessionServerKey, user.token));
    expect(view.pendingDeviceReset).toBeNull();
    expect(view.reauthenticatedUntil).not.toBeNull();
    expect(new Date(view.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    const stored = await withOwnerClient(async (client) => {
      const result = await client.query<{ last_seen_at: Date; expires_at: Date }>(
        `SELECT last_seen_at, expires_at FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.userId],
      );
      return result.rows[0];
    });
    expect((stored?.last_seen_at.getTime() ?? 0)).toBeGreaterThan(Date.now() - 60_000);
    expect((stored?.expires_at.getTime() ?? 0)).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    // SQL fixtures for revoked, idle-expired and absolute-expired rows.
    const expiredTokens = {
      revoked: newSessionToken(),
      idle: newSessionToken(),
      absolute: newSessionToken(),
    };
    await withOwnerClient(async (client) => {
      for (const [kind, token] of Object.entries(expiredTokens)) {
        const tokenHash = hashToken(token);
        const csrfHash = hashCsrfToken(
          deriveCsrfToken(config.sessionServerKey, token),
        );
        if (kind === 'revoked') {
          await client.query(
            `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at,
               expires_at, absolute_expires_at, reauthenticated_at, last_seen_at, revoked_at)
             VALUES ($1, $2, $3, now() - interval '1 day', now() + interval '5 days',
                     now() + interval '20 days', now() - interval '1 day',
                     now() - interval '1 day', now() - interval '1 minute')`,
            [user.userId, tokenHash, csrfHash],
          );
        } else if (kind === 'idle') {
          await client.query(
            `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at,
               expires_at, absolute_expires_at, reauthenticated_at, last_seen_at)
             VALUES ($1, $2, $3, now() - interval '10 days', now() - interval '1 hour',
                     now() + interval '20 days', now() - interval '10 days',
                     now() - interval '10 days')`,
            [user.userId, tokenHash, csrfHash],
          );
        } else {
          await client.query(
            `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at,
               expires_at, absolute_expires_at, reauthenticated_at, last_seen_at)
             VALUES ($1, $2, $3, now() - interval '40 days', now() - interval '2 hours',
                     now() - interval '1 hour', now() - interval '40 days',
                     now() - interval '40 days')`,
            [user.userId, tokenHash, csrfHash],
          );
        }
      }
    });

    for (const [kind, token] of Object.entries(expiredTokens)) {
      const rejected = await request(server)
        .get('/api/v1/session')
        .set('Cookie', `__Host-seer_session=${token}`);
      expect(rejected.status).toBe(401);
      expect((rejected.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
      void kind;
    }
    const tampered = await request(server)
      .get('/api/v1/session')
      .set('Cookie', `__Host-seer_session=${newSessionToken()}`);
    expect(tampered.status).toBe(401);

    const activeRowState = await withOwnerClient(async (client) => {
      const result = await client.query<{ revoked_at: Date | null; absolute_expires_at: Date }>(
        `SELECT revoked_at, absolute_expires_at FROM sessions
          WHERE user_id = $1 AND revoked_at IS NULL
            AND expires_at > now() AND absolute_expires_at > now()`,
        [user.userId],
      );
      return result.rows;
    });
    // The revoked fixture was excluded; only the original session remains active.
    expect(activeRowState).toHaveLength(1);
  });

  it('logs out: revokes the session, clears the cookie with the right attributes, audits and blocks reuse', async () => {
    const user = await signupUser(server, config);
    const response = await authed('delete', '/api/v1/session', user);
    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    const clearHeader = findSetCookie(response, '__Host-seer_session');
    expect(clearHeader).toBe(
      '__Host-seer_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
    );

    const db = await withOwnerClient(async (client) => {
      const result = await client.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM sessions WHERE user_id = $1',
        [user.userId],
      );
      return result.rows[0];
    });
    expect(db?.revoked_at).not.toBeNull();

    const reuse = await request(server).get('/api/v1/session').set('Cookie', user.cookie);
    expect(reuse.status).toBe(401);

    const audit = await withOwnerClient(async (client) => {
      const result = await client.query<{
        actor_id: string;
        action: string;
        target_type: string;
        target_id: string;
        outcome: string;
        address_hash: Buffer;
      }>(
        `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
                outcome, address_hash
           FROM audit_events WHERE request_id = $1`,
        [response.headers['x-request-id']],
      );
      return result.rows;
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_id: user.userId,
      action: 'auth.signout',
      target_type: 'session',
      outcome: 'SUCCESS',
    });
    expect(audit[0]?.target_id).toMatch(UUID_REGEX);
    expect(
      audit[0]?.address_hash.equals(
        rateLimitAddressHash(config.rateLimitHmacKey, '127.0.0.1'),
      ),
    ).toBe(true);
  });

  it('requires CSRF and Origin on authenticated unsafe routes', async () => {
    const user = await signupUser(server, config);

    const missingCsrf = await request(server)
      .delete(`/api/v1/sessions/${RANDOM_UUID}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie);
    expect(missingCsrf.status).toBe(403);
    expect((missingCsrf.body as { error: { code: string } }).error.code).toBe('CSRF_INVALID');

    const wrongCsrf = await request(server)
      .delete(`/api/v1/sessions/${RANDOM_UUID}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', 'not-the-token');
    expect(wrongCsrf.status).toBe(403);
    expect((wrongCsrf.body as { error: { code: string } }).error.code).toBe('CSRF_INVALID');

    const rightCsrf = await request(server)
      .delete(`/api/v1/sessions/${RANDOM_UUID}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf);
    expect(rightCsrf.status).toBe(404);
    expect((rightCsrf.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');

    const missingOrigin = await request(server)
      .delete('/api/v1/session')
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf);
    expect(missingOrigin.status).toBe(403);
    expect((missingOrigin.body as { error: { code: string } }).error.code).toBe(
      'ORIGIN_REJECTED',
    );

    const foreignOrigin = await request(server)
      .post('/api/v1/security/recovery-codes')
      .set('Origin', 'https://evil.example.test')
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf)
      .send({ password: STRONG_PASSWORD });
    expect(foreignOrigin.status).toBe(403);
    expect((foreignOrigin.body as { error: { code: string } }).error.code).toBe(
      'ORIGIN_REJECTED',
    );

    const noCookie = await request(server)
      .post('/api/v1/session/reauth')
      .set('Origin', config.appOrigin)
      .set('X-CSRF-Token', user.csrf)
      .send({ password: STRONG_PASSWORD });
    expect(noCookie.status).toBe(401);
    expect((noCookie.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');

    // The session survived every rejected request.
    const stillValid = await request(server).get('/api/v1/session').set('Cookie', user.cookie);
    expect(stillValid.status).toBe(200);
  });

  it('reauthenticates by rotating the same session row in place, auditing failures and limiting attempts', async () => {
    const userA = await signupUser(server, config);
    const second = await signin(server, config, userA.username, userA.password);
    expect(second.status).toBe(200);
    const sessionBToken = cookieValue(
      findSetCookie(second, '__Host-seer_session') as string,
    );
    const sessionB: SignedUpUser = {
      ...userA,
      token: sessionBToken,
      cookie: `__Host-seer_session=${sessionBToken}`,
      csrf: (second.body as { csrfToken: string }).csrfToken,
    };

    const before = await withOwnerClient(async (client) => {
      const result = await client.query<{
        id: string;
        created_at: Date;
        token_hash: Buffer;
        reauthenticated_at: Date | null;
      }>(
        `SELECT id, created_at, token_hash, reauthenticated_at
           FROM sessions WHERE user_id = $1 AND token_hash = $2`,
        [userA.userId, hashToken(userA.token)],
      );
      const count = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
        [userA.userId],
      );
      return { session: result.rows[0], count: count.rows[0]?.count };
    });

    const reauth = await request(server)
      .post('/api/v1/session/reauth')
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf)
      .send({ password: userA.password });
    expect(reauth.status).toBe(200);
    const reauthBody = reauth.body as { csrfToken: string; reauthenticatedUntil: string };
    expect(Object.keys(reauthBody).sort()).toEqual(['csrfToken', 'reauthenticatedUntil']);
    expect(reauthBody.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(reauthBody.csrfToken).not.toBe(userA.csrf);
    expect(Date.parse(reauthBody.reauthenticatedUntil)).toBeGreaterThan(Date.now() + 14 * 60_000);
    const newCookie = findSetCookie(reauth, '__Host-seer_session');
    expect(newCookie).toContain('Path=/');
    expect(newCookie).toContain('Secure');
    expect(newCookie).toContain('HttpOnly');
    expect(newCookie).toContain('SameSite=Lax');
    const newToken = cookieValue(newCookie as string);
    expect(newToken).not.toBe(userA.token);
    expect(reauthBody.csrfToken).toBe(deriveCsrfToken(config.sessionServerKey, newToken));

    const after = await withOwnerClient(async (client) => {
      const result = await client.query<{
        id: string;
        created_at: Date;
        token_hash: Buffer;
        csrf_token_hash: Buffer;
        reauthenticated_at: Date | null;
      }>(
        `SELECT id, created_at, token_hash, csrf_token_hash, reauthenticated_at
           FROM sessions WHERE user_id = $1 AND id = $2`,
        [userA.userId, before.session?.id],
      );
      const count = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
        [userA.userId],
      );
      return { session: result.rows[0], count: count.rows[0]?.count };
    });
    expect(after.session?.id).toBe(before.session?.id);
    expect(after.session?.created_at.getTime()).toBe(before.session?.created_at.getTime());
    expect(after.session?.token_hash.equals(hashToken(newToken))).toBe(true);
    expect(after.session?.token_hash.equals(before.session?.token_hash as Buffer)).toBe(false);
    expect(after.session?.csrf_token_hash.equals(hashCsrfToken(reauthBody.csrfToken))).toBe(true);
    expect(after.session?.reauthenticated_at?.getTime() ?? 0).toBeGreaterThanOrEqual(
      before.session?.reauthenticated_at?.getTime() ?? 0,
    );
    expect(after.count).toBe(before.count);

    // Old token is rejected; session B remains active; no reauth success audit event exists.
    const oldTokenUse = await request(server).get('/api/v1/session').set('Cookie', userA.cookie);
    expect(oldTokenUse.status).toBe(401);
    const sessionCheck = await request(server)
      .get('/api/v1/session')
      .set('Cookie', sessionB.cookie);
    expect(sessionCheck.status).toBe(200);
    const reauthAudit = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE request_id = $1',
        [reauth.headers['x-request-id']],
      );
      return result.rows[0]?.count;
    });
    expect(reauthAudit).toBe(0);

    const rotatedUser: SignedUpUser = {
      ...userA,
      token: newToken,
      cookie: `__Host-seer_session=${newToken}`,
      csrf: reauthBody.csrfToken,
    };

    // Wrong password -> 401 INVALID_CREDENTIALS + auth.password.reauth.failure audit, no rotation.
    const wrong = await request(server)
      .post('/api/v1/session/reauth')
      .set('Origin', config.appOrigin)
      .set('Cookie', rotatedUser.cookie)
      .set('X-CSRF-Token', rotatedUser.csrf)
      .send({ password: 'wrong current password' });
    expect(wrong.status).toBe(401);
    expect((wrong.body as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');
    expect(findSetCookie(wrong, '__Host-seer_session')).toBeUndefined();
    const wrongAudit = await withOwnerClient(async (client) => {
      const result = await client.query<{
        actor_id: string;
        target_id: string;
        target_type: string;
        outcome: string;
        action: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT actor_id::text AS actor_id, target_id::text AS target_id, target_type,
                outcome, action, metadata
           FROM audit_events WHERE request_id = $1`,
        [wrong.headers['x-request-id']],
      );
      return result.rows;
    });
    expect(wrongAudit).toEqual([
      expect.objectContaining({
        action: 'auth.password.reauth.failure',
        target_type: 'session',
        actor_id: userA.userId,
        target_id: before.session?.id,
        outcome: 'FAILURE',
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      }),
    ]);

    // 5 attempts per session per 15 minutes: the successful reauth was #1, this wrong
    // attempt was #2, three more are allowed and the next is 429.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = await request(server)
        .post('/api/v1/session/reauth')
        .set('Origin', config.appOrigin)
        .set('Cookie', rotatedUser.cookie)
        .set('X-CSRF-Token', rotatedUser.csrf)
        .send({ password: 'wrong current password' });
      expect(failed.status).toBe(401);
    }
    const limited = await request(server)
      .post('/api/v1/session/reauth')
      .set('Origin', config.appOrigin)
      .set('Cookie', rotatedUser.cookie)
      .set('X-CSRF-Token', rotatedUser.csrf)
      .send({ password: 'wrong current password' });
    expect(limited.status).toBe(429);
    expect((limited.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(limited.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3600);

    const limitState = await withOwnerClient(async (client) => {
      const result = await client.query<{ scope: string; count: number; blocked_until: Date | null }>(
        `SELECT scope, count, blocked_until FROM auth_rate_limits
          WHERE scope IN ('security.reauth.session.15m', 'security.credential.address.hour')
          ORDER BY scope`,
      );
      return result.rows;
    });
    const sessionLimit = limitState.find((row) => row.scope === 'security.reauth.session.15m');
    expect(sessionLimit?.count).toBe(5);
    expect(sessionLimit?.blocked_until).not.toBeNull();
  });

  it('changes the password: rotates current session, revokes others/devices/codes, reissues codes and audits', async () => {
    const userA = await signupUser(server, config);
    const second = await signin(server, config, userA.username, userA.password);
    const sessionBToken = cookieValue(findSetCookie(second, '__Host-seer_session') as string);
    const seed = await withOwnerClient(async (client) => {
      const before = await client.query<{
        id: string;
        created_at: Date;
        password_hash: string;
      }>(
        `SELECT s.id, s.created_at, u.password_hash FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.user_id = $1 AND s.token_hash = $2`,
        [userA.userId, hashToken(userA.token)],
      );
      const deviceIds: string[] = [];
      for (const label of ['Laptop', 'Phone']) {
        const device = await client.query<{ id: string }>(
          `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
           VALUES ($1, $2, 'TestOS', $3, now() + interval '90 days') RETURNING id`,
          [userA.userId, label, hashToken(`device-${label}`)],
        );
        if (device.rows[0]?.id) deviceIds.push(device.rows[0].id);
      }
      const oldCodes = await client.query<{ id: string }>(
        'SELECT id FROM recovery_codes WHERE user_id = $1 AND revoked_at IS NULL',
        [userA.userId],
      );
      return {
        session: before.rows[0],
        deviceIds,
        oldCodeCount: oldCodes.rows.length,
      };
    });
    expect(seed.oldCodeCount).toBe(10);

    // D1 rejection on newPassword leaves everything unchanged.
    const d1 = await request(server)
      .post('/api/v1/security/password')
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf)
      .send({ currentPassword: userA.password, newPassword: `my ${userA.username} password` });
    expect(d1.status).toBe(422);
    expect((d1.body as { error: { code: string; fields: Array<{ path: string; code: string }> } }).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fields: [expect.objectContaining({ path: 'newPassword', code: 'PASSWORD_CONTAINS_USERNAME' })],
    });

    const wrongCurrent = await request(server)
      .post('/api/v1/security/password')
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf)
      .send({ currentPassword: 'wrong current password', newPassword: 'second quiet river lantern 1111' });
    expect(wrongCurrent.status).toBe(401);
    expect((wrongCurrent.body as { error: { code: string } }).error.code).toBe(
      'INVALID_CREDENTIALS',
    );

    const newPassword = 'second quiet river lantern 1111';
    const changed = await request(server)
      .post('/api/v1/security/password')
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf)
      .send({ currentPassword: userA.password, newPassword });
    expect(changed.status).toBe(200);
    const body = changed.body as { csrfToken: string; recoveryCodes: string[] };
    expect(Object.keys(body).sort()).toEqual(['csrfToken', 'recoveryCodes']);
    expect(body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.recoveryCodes).toHaveLength(10);
    expect(body.recoveryCodes.every((code) => /^[A-Z2-7]{26}$/.test(code))).toBe(true);
    const newSetCookie = findSetCookie(changed, '__Host-seer_session');
    expect(newSetCookie).toContain('Secure');
    expect(newSetCookie).toContain('HttpOnly');
    expect(newSetCookie).toContain('SameSite=Lax');
    expect(newSetCookie).toContain('Path=/');
    const newToken = cookieValue(newSetCookie as string);
    expect(newToken).not.toBe(userA.token);
    expect(body.csrfToken).toBe(deriveCsrfToken(config.sessionServerKey, newToken));

    const db = await withOwnerClient(async (client) => {
      const sessionA = await client.query<{
        id: string;
        created_at: Date;
        token_hash: Buffer;
        csrf_token_hash: Buffer;
        reauthenticated_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT id, created_at, token_hash, csrf_token_hash, reauthenticated_at, revoked_at
           FROM sessions WHERE user_id = $1 AND id = $2`,
        [userA.userId, seed.session?.id],
      );
      const sessionB = await client.query<{ revoked_at: Date | null }>(
        `SELECT revoked_at FROM sessions WHERE user_id = $1 AND token_hash = $2`,
        [userA.userId, hashToken(sessionBToken)],
      );
      const devices = await client.query<{ id: string; revoked_at: Date | null }>(
        `SELECT id::text AS id, revoked_at FROM trusted_devices WHERE user_id = $1`,
        [userA.userId],
      );
      const activeCodes = await client.query<{ code_hash: Buffer }>(
        `SELECT code_hash FROM recovery_codes
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
        [userA.userId],
      );
      const userRow = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [userA.userId],
      );
      return {
        sessionA: sessionA.rows[0],
        sessionB: sessionB.rows[0],
        devices: devices.rows,
        activeCodes: activeCodes.rows,
        passwordHash: userRow.rows[0]?.password_hash,
      };
    });
    expect(db.sessionA?.id).toBe(seed.session?.id);
    expect(db.sessionA?.created_at.getTime()).toBe(seed.session?.created_at.getTime());
    expect(db.sessionA?.revoked_at).toBeNull();
    expect(db.sessionA?.token_hash.equals(hashToken(newToken))).toBe(true);
    expect(db.sessionA?.csrf_token_hash.equals(hashCsrfToken(body.csrfToken))).toBe(true);
    expect(db.sessionA?.reauthenticated_at?.getTime() ?? 0).toBeGreaterThanOrEqual(
      Date.now() - 60_000,
    );
    expect(db.sessionB?.revoked_at).not.toBeNull();
    expect(db.devices).toHaveLength(2);
    expect(db.devices.every((device) => device.revoked_at !== null)).toBe(true);
    expect(db.activeCodes).toHaveLength(10);
    expect(db.passwordHash).not.toBe(seed.session?.password_hash);

    const audit = await withOwnerClient(async (client) => {
      const result = await client.query<{
        action: string;
        target_type: string;
        target_id: string;
        actor_id: string;
        outcome: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT action, target_type, target_id::text AS target_id, actor_id::text AS actor_id,
                outcome, metadata
           FROM audit_events WHERE request_id = $1`,
        [changed.headers['x-request-id']],
      );
      return result.rows;
    });
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'auth.password.change',
        target_type: 'user',
        target_id: userA.userId,
        actor_id: userA.userId,
        outcome: 'SUCCESS',
        metadata: { scope: 'password_change' },
      }),
    ]);

    // Old session A token fails; session B fails; new token works; old password fails; new signs in.
    const oldA = await request(server).get('/api/v1/session').set('Cookie', userA.cookie);
    expect(oldA.status).toBe(401);
    const oldB = await request(server)
      .get('/api/v1/session')
      .set('Cookie', `__Host-seer_session=${sessionBToken}`);
    expect(oldB.status).toBe(401);
    const rotatedUser: SignedUpUser = {
      ...userA,
      token: newToken,
      cookie: `__Host-seer_session=${newToken}`,
      csrf: body.csrfToken,
    };
    const rotatedView = await request(server)
      .get('/api/v1/session')
      .set('Cookie', rotatedUser.cookie);
    expect(rotatedView.status).toBe(200);
    const oldPassword = await signin(server, config, userA.username, userA.password);
    expect(oldPassword.status).toBe(401);
    const newSignin = await signin(server, config, userA.username, newPassword);
    expect(newSignin.status).toBe(200);
  });

  it('regenerates recovery codes after password confirmation, refreshes the reauth window and audits', async () => {
    const user = await signupUser(server, config);
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE sessions SET reauthenticated_at = now() - interval '20 minutes'
          WHERE user_id = $1`,
        [user.userId],
      );
    });

    const wrong = await request(server)
      .post('/api/v1/security/recovery-codes')
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf)
      .send({ password: 'wrong password' });
    expect(wrong.status).toBe(401);
    expect((wrong.body as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');

    const regenerated = await request(server)
      .post('/api/v1/security/recovery-codes')
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf)
      .send({ password: user.password });
    expect(regenerated.status).toBe(200);
    const body = regenerated.body as { recoveryCodes: string[] };
    expect(Object.keys(body)).toEqual(['recoveryCodes']);
    expect(body.recoveryCodes).toHaveLength(10);
    expect(body.recoveryCodes).not.toEqual(user.recoveryCodes);
    for (const code of body.recoveryCodes) expect(code).toMatch(/^[A-Z2-7]{26}$/);
    expect(findSetCookie(regenerated, '__Host-seer_session')).toBeUndefined();

    const db = await withOwnerClient(async (client) => {
      const session = await client.query<{
        reauthenticated_at: Date | null;
        token_hash: Buffer;
      }>(
        `SELECT reauthenticated_at, token_hash FROM sessions WHERE user_id = $1`,
        [user.userId],
      );
      const active = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM recovery_codes
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
        [user.userId],
      );
      return { session: session.rows[0], active: active.rows[0]?.count };
    });
    expect(db.session?.token_hash.equals(hashToken(user.token))).toBe(true);
    expect(db.session?.reauthenticated_at?.getTime() ?? 0).toBeGreaterThan(Date.now() - 60_000);
    expect(db.active).toBe(10);

    const view = await request(server).get('/api/v1/session').set('Cookie', user.cookie);
    expect(view.status).toBe(200);
    expect(
      Date.parse((view.body as { reauthenticatedUntil: string }).reauthenticatedUntil),
    ).toBeGreaterThan(Date.now() + 14 * 60_000);

    const audit = await withOwnerClient(async (client) => {
      const result = await client.query<{
        action: string;
        target_type: string;
        target_id: string;
        actor_id: string;
        outcome: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT action, target_type, target_id::text AS target_id, actor_id::text AS actor_id,
                outcome, metadata
           FROM audit_events WHERE request_id = $1`,
        [regenerated.headers['x-request-id']],
      );
      return result.rows;
    });
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'auth.recovery_code.regenerate',
        target_type: 'user',
        target_id: user.userId,
        actor_id: user.userId,
        outcome: 'SUCCESS',
        metadata: { scope: 'recovery_codes' },
      }),
    ]);
  });

  it('lists sessions and revokes owned sessions while returning 404 for foreign or missing ids', async () => {
    const userA = await signupUser(server, config);
    const userB = await signupUser(server, config);
    const second = await signin(server, config, userA.username, userA.password);
    const sessionBToken = cookieValue(findSetCookie(second, '__Host-seer_session') as string);
    const secondBody = second.body as { user: { id: string }; csrfToken: string };
    expect(secondBody.user.id).toBe(userA.userId);

    const list = await request(server).get('/api/v1/sessions').set('Cookie', userA.cookie);
    expect(list.status).toBe(200);
    const items = (list.body as { items: Array<Record<string, unknown>> }).items;
    expect(items).toHaveLength(2);
    expect(items.filter((item) => item['current'] === true)).toHaveLength(1);
    for (const item of items) {
      expect(item['id']).toMatch(UUID_REGEX);
      expect(typeof item['createdAt']).toBe('string');
      expect(typeof item['lastSeenAt']).toBe('string');
      expect(item['deviceName']).toBeNull();
    }
    const ids = items.map((item) => item['id'] as string);
    expect(ids).not.toContain(userB.userId);

    const secondSessionId = ids.find((id) => id !== items.find((item) => item['current'] === true)?.['id']);
    expect(secondSessionId).toMatch(UUID_REGEX);

    const revokedOther = await request(server)
      .delete(`/api/v1/sessions/${secondSessionId}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(revokedOther.status).toBe(204);
    const revokedUse = await request(server)
      .get('/api/v1/session')
      .set('Cookie', `__Host-seer_session=${sessionBToken}`);
    expect(revokedUse.status).toBe(401);

    const revokeAudit = await withOwnerClient(async (client) => {
      const result = await client.query<{
        action: string;
        target_type: string;
        target_id: string;
        actor_id: string;
        outcome: string;
      }>(
        `SELECT action, target_type, target_id::text AS target_id, actor_id::text AS actor_id, outcome
           FROM audit_events WHERE request_id = $1`,
        [revokedOther.headers['x-request-id']],
      );
      return result.rows;
    });
    expect(revokeAudit).toEqual([
      expect.objectContaining({
        action: 'auth.session.revoke',
        target_type: 'session',
        target_id: secondSessionId,
        actor_id: userA.userId,
        outcome: 'SUCCESS',
      }),
    ]);

    const foreign = await request(server)
      .delete(`/api/v1/sessions/${RANDOM_UUID}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(foreign.status).toBe(404);

    const userBSessionId = await withOwnerClient(async (client) => {
      const result = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM sessions WHERE user_id = $1',
        [userB.userId],
      );
      return result.rows[0]?.id;
    });
    const foreignOwned = await request(server)
      .delete(`/api/v1/sessions/${userBSessionId}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(foreignOwned.status).toBe(404);
    const bStillValid = await request(server).get('/api/v1/session').set('Cookie', userB.cookie);
    expect(bStillValid.status).toBe(200);

    const currentId = items.find((item) => item['current'] === true)?.['id'] as string;
    const revokeCurrent = await request(server)
      .delete(`/api/v1/sessions/${currentId}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(revokeCurrent.status).toBe(204);
    const clearHeader = findSetCookie(revokeCurrent, '__Host-seer_session');
    expect(clearHeader).toContain('Max-Age=0');
    expect(clearHeader).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect(clearHeader).toContain('Secure');
    expect(clearHeader).toContain('HttpOnly');
    expect(clearHeader).toContain('SameSite=Lax');
    expect(clearHeader).toContain('Path=/');
    const currentUse = await request(server).get('/api/v1/session').set('Cookie', userA.cookie);
    expect(currentUse.status).toBe(401);
  });

  it('lists and revokes trusted devices with ownership checks, cookie clearing and audit', async () => {
    const userA = await signupUser(server, config);
    const userB = await signupUser(server, config);
    const deviceTokenA = 'device-token-for-user-a';
    const seeded = await withOwnerClient(async (client) => {
      const deviceA = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, last_used_at, expires_at)
         VALUES ($1, 'Laptop', 'macOS', $2, now(), now() + interval '90 days') RETURNING id`,
        [userA.userId, hashToken(deviceTokenA)],
      );
      const deviceB = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Phone', 'Android', $2, now() + interval '90 days') RETURNING id`,
        [userB.userId, hashToken('device-token-for-user-b')],
      );
      return { deviceA: deviceA.rows[0]?.id, deviceB: deviceB.rows[0]?.id };
    });
    expect(seeded.deviceA).toMatch(UUID_REGEX);

    const list = await request(server)
      .get('/api/v1/trusted-devices')
      .set('Cookie', userA.cookie);
    expect(list.status).toBe(200);
    const items = (list.body as { items: Array<Record<string, unknown>> }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: seeded.deviceA,
      name: 'Laptop',
      platform: 'macOS',
      current: false,
    });
    expect(typeof items[0]?.['lastUsedAt']).toBe('string');
    expect(typeof items[0]?.['expiresAt']).toBe('string');
    expect(items[0]?.['id']).not.toBe(seeded.deviceB);

    const foreign = await request(server)
      .delete(`/api/v1/trusted-devices/${seeded.deviceB}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(foreign.status).toBe(404);
    const bDeviceState = await withOwnerClient(async (client) => {
      const result = await client.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM trusted_devices WHERE id = $1',
        [seeded.deviceB],
      );
      return result.rows[0]?.revoked_at;
    });
    expect(bDeviceState).toBeNull();

    const malformed = await request(server)
      .delete('/api/v1/trusted-devices/not-a-uuid')
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(malformed.status).toBe(404);

    const revoke = await request(server)
      .delete(`/api/v1/trusted-devices/${seeded.deviceA}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', `${userA.cookie}; __Host-seer_device=${deviceTokenA}`)
      .set('X-CSRF-Token', userA.csrf);
    expect(revoke.status).toBe(204);
    const clearDevice = findSetCookie(revoke, '__Host-seer_device');
    expect(clearDevice).toBe(
      '__Host-seer_device=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
    );

    const db = await withOwnerClient(async (client) => {
      const device = await client.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM trusted_devices WHERE id = $1',
        [seeded.deviceA],
      );
      const audit = await client.query<{
        action: string;
        target_type: string;
        target_id: string;
        actor_id: string;
        outcome: string;
      }>(
        `SELECT action, target_type, target_id::text AS target_id, actor_id::text AS actor_id, outcome
           FROM audit_events WHERE request_id = $1`,
        [revoke.headers['x-request-id']],
      );
      return { revokedAt: device.rows[0]?.revoked_at, audit: audit.rows };
    });
    expect(db.revokedAt).not.toBeNull();
    expect(db.audit).toEqual([
      expect.objectContaining({
        action: 'auth.trusted_device.revoke',
        target_type: 'trusted_device',
        target_id: seeded.deviceA,
        actor_id: userA.userId,
        outcome: 'SUCCESS',
      }),
    ]);

    const again = await request(server)
      .delete(`/api/v1/trusted-devices/${seeded.deviceA}`)
      .set('Origin', config.appOrigin)
      .set('Cookie', userA.cookie)
      .set('X-CSRF-Token', userA.csrf);
    expect(again.status).toBe(404);
  });

  it('returns an empty trusted-device list for a new account', async () => {
    const user = await signupUser(server, config);
    const list = await request(server)
      .get('/api/v1/trusted-devices')
      .set('Cookie', user.cookie);
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ items: [] });
  });

  it('supports the separate permit-capped app configuration for legal meta', async () => {
    const other = await createIdentityTestApp(
      integrationApiConfig({ termsVersion: 'other-terms', privacyNoticeVersion: 'other-privacy' }),
    );
    try {
      const legal = await request(other.server).get('/api/v1/meta/legal');
      expect(legal.status).toBe(200);
      expect(legal.body).toEqual({
        termsVersion: 'other-terms',
        privacyNoticeVersion: 'other-privacy',
      });
    } finally {
      await other.close();
    }
  });

  it('writes no metadata beyond the audit allow-list for session and security events', async () => {
    const user = await signupUser(server, config);
    await request(server)
      .post('/api/v1/session/reauth')
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf)
      .send({ password: 'wrong password' });
    await request(server)
      .post('/api/v1/security/recovery-codes')
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf)
      .send({ password: user.password });
    await request(server)
      .delete('/api/v1/session')
      .set('Origin', config.appOrigin)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrf);

    const rows = await withOwnerClient(async (client) => {
      const result = await client.query<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata FROM audit_events
          WHERE actor_id = $1 ORDER BY id`,
        [user.userId],
      );
      return result.rows;
    });
    expect(rows.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'auth.signup',
        'auth.password.reauth.failure',
        'auth.recovery_code.regenerate',
        'auth.signout',
      ]),
    );
    for (const row of rows) {
      for (const key of Object.keys(row.metadata)) {
        expect([
          'reason_code',
          'scope',
          'result_code',
          'rate_limit_scope',
          'privacy_notice_version',
          'method',
          'count',
        ]).toContain(key);
      }
      const serialized = JSON.stringify(row.metadata);
      expect(serialized).not.toContain(user.password);
      expect(serialized).not.toContain(user.token);
      expect(serialized).not.toContain(user.csrf);
    }
  });
});
