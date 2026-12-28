import { jest } from '@jest/globals';
import request from 'supertest';
import {
  deriveCsrfToken,
  generateRecoveryCodes,
  hashCsrfToken,
  hashRecoveryCode,
  hashToken,
} from '../../src/crypto/index.js';
import {
  CACHE_CONTROL_NO_STORE,
  CONTENT_SECURITY_POLICY,
  CROSS_ORIGIN_OPENER_POLICY,
  CROSS_ORIGIN_RESOURCE_POLICY,
  PERMISSIONS_POLICY,
  REFERRER_POLICY,
  STRICT_TRANSPORT_SECURITY,
  X_CONTENT_TYPE_OPTIONS,
} from '../../src/common/index.js';
import { AUDIT_METADATA_KEYS } from '../../src/audit/index.js';
import { rateLimitAddressHash, rateLimitUsernameHash } from '../../src/ratelimit/index.js';
import { uniqueSuffix, withOwnerClient } from './helpers.js';
import {
  STRONG_PASSWORD,
  cookieValue,
  createIdentityTestApp,
  findSetCookie,
  getSetCookies,
  integrationApiConfig,
  resetIdentityTestState,
  signin,
  signupUser,
  type TestIdentityApp,
} from './identity-helpers.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECOVERY_CODE_REGEX = /^[A-Z2-7]{26}$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]{43}$/;

interface AuditRow {
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: string;
  request_id: string;
  address_hash: Buffer | null;
  metadata: Record<string, unknown>;
}

async function auditRowsFor(requestId: string): Promise<AuditRow[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<AuditRow>(
      `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
              outcome, request_id::text AS request_id, address_hash, metadata
         FROM audit_events WHERE request_id = $1 ORDER BY id`,
      [requestId],
    );
    return result.rows;
  });
}

function requestIdOf(response: request.Response): string {
  return String(response.headers['x-request-id']);
}

function withoutRequestId(body: unknown): unknown {
  const record = body as { error?: Record<string, unknown> };
  if (record.error === undefined) return body;
  const copy = { ...record.error };
  delete copy['requestId'];
  return { error: copy };
}

describe('identity auth API (PostgreSQL 16, booted Nest app)', () => {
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

  it('serves current legal versions, keeps health working and sends security headers, no-store and X-Request-Id', async () => {
    const legal = await request(server).get('/api/v1/meta/legal');
    expect(legal.status).toBe(200);
    expect(legal.body).toEqual({
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
    });
    expect(legal.headers['x-request-id']).toMatch(UUID_REGEX);
    expect(legal.headers['cache-control']).toBe(CACHE_CONTROL_NO_STORE);
    expect(legal.headers['strict-transport-security']).toBe(STRICT_TRANSPORT_SECURITY);
    expect(
      legal.headers['content-security-policy-report-only'] ??
        legal.headers['content-security-policy'],
    ).toBe(CONTENT_SECURITY_POLICY);
    expect(legal.headers['x-content-type-options']).toBe(X_CONTENT_TYPE_OPTIONS);
    expect(legal.headers['referrer-policy']).toBe(REFERRER_POLICY);
    expect(legal.headers['permissions-policy']).toBe(PERMISSIONS_POLICY);
    expect(legal.headers['cross-origin-opener-policy']).toBe(CROSS_ORIGIN_OPENER_POLICY);
    expect(legal.headers['cross-origin-resource-policy']).toBe(CROSS_ORIGIN_RESOURCE_POLICY);

    const health = await request(server).get('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const unauthenticated = await request(server).get('/api/v1/session');
    expect(unauthenticated.status).toBe(401);
    const requestId = requestIdOf(unauthenticated);
    expect(requestId).toMatch(UUID_REGEX);
    expect(unauthenticated.headers['cache-control']).toBe(CACHE_CONTROL_NO_STORE);
    expect(unauthenticated.headers['strict-transport-security']).toBe(
      STRICT_TRANSPORT_SECURITY,
    );
    expect((unauthenticated.body as { error: { requestId: string } }).error.requestId).toBe(
      requestId,
    );
  });

  it('signs up: 201 DTO, cookie attributes, hashed material, built-in categories and audit', async () => {
    const username = `Signup_${uniqueSuffix()}`;
    const response = await request(server)
      .post('/api/v1/auth/signup')
      .set('Origin', config.appOrigin)
      .send({
        username,
        password: STRONG_PASSWORD,
        adultConfirmed: true,
        termsVersion: config.termsVersion,
        privacyNoticeVersion: config.privacyNoticeVersion,
      });

    expect(response.status).toBe(201);
    const body = response.body as {
      user: Record<string, unknown>;
      csrfToken: string;
      recoveryCodes: string[];
    };
    expect(Object.keys(body).sort()).toEqual(['csrfToken', 'recoveryCodes', 'user']);
    expect(body.user).toMatchObject({
      username,
      reportingCurrency: 'LKR',
      timeZone: 'UTC',
      preferences: {},
    });
    expect(body.user['id']).toMatch(UUID_REGEX);
    expect(typeof body.user['createdAt']).toBe('string');
    expect(body.csrfToken).toMatch(BASE64URL_REGEX);
    expect(body.recoveryCodes).toHaveLength(10);
    for (const code of body.recoveryCodes) expect(code).toMatch(RECOVERY_CODE_REGEX);

    const setCookie = findSetCookie(response, '__Host-seer_session');
    expect(setCookie).toBeDefined();
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=604800');
    expect(setCookie).not.toContain('Domain=');
    const token = cookieValue(setCookie as string);
    expect(token).toMatch(BASE64URL_REGEX);
    expect(body.csrfToken).toBe(deriveCsrfToken(config.sessionServerKey, token));

    const userId = body.user['id'] as string;
    const db = await withOwnerClient(async (client) => {
      const user = await client.query<{
        adult_attested_at: Date;
        terms_version: string;
        privacy_notice_version: string;
        reporting_currency: string;
        time_zone: string;
      }>(
        `SELECT adult_attested_at, terms_version, privacy_notice_version,
                reporting_currency, time_zone FROM users WHERE id = $1`,
        [userId],
      );
      const categories = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM categories
          WHERE user_id = $1 AND system_key IS NOT NULL`,
        [userId],
      );
      const recovery = await client.query<{ code_hash: Buffer; used_at: Date | null; revoked_at: Date | null }>(
        'SELECT code_hash, used_at, revoked_at FROM recovery_codes WHERE user_id = $1',
        [userId],
      );
      const sessions = await client.query<{
        id: string;
        token_hash: Buffer;
        csrf_token_hash: Buffer;
        created_at: Date;
        expires_at: Date;
        absolute_expires_at: Date;
        reauthenticated_at: Date | null;
      }>(
        `SELECT id, token_hash, csrf_token_hash, created_at, expires_at,
                absolute_expires_at, reauthenticated_at FROM sessions WHERE user_id = $1`,
        [userId],
      );
      return { user: user.rows[0], categories: categories.rows[0]?.count, recovery: recovery.rows, sessions: sessions.rows };
    });

    expect(db.user?.terms_version).toBe(config.termsVersion);
    expect(db.user?.privacy_notice_version).toBe(config.privacyNoticeVersion);
    expect(db.user?.adult_attested_at).toBeInstanceOf(Date);
    expect(db.categories).toBe(15);
    expect(db.recovery).toHaveLength(10);
    const storedHashes = new Set(db.recovery.map((row) => row.code_hash.toString('hex')));
    for (const code of body.recoveryCodes) {
      expect(storedHashes.has(hashRecoveryCode(code, config.recoveryPepper).toString('hex'))).toBe(
        true,
      );
    }
    expect(db.recovery.every((row) => row.used_at === null && row.revoked_at === null)).toBe(true);

    expect(db.sessions).toHaveLength(1);
    const session = db.sessions[0];
    expect(session?.token_hash.equals(hashToken(token))).toBe(true);
    expect(session?.token_hash.equals(Buffer.from(token))).toBe(false);
    expect(session?.csrf_token_hash.equals(hashCsrfToken(body.csrfToken))).toBe(true);
    expect(session?.reauthenticated_at).not.toBeNull();
    const idle = (session?.expires_at.getTime() ?? 0) - (session?.created_at.getTime() ?? 0);
    const absolute =
      (session?.absolute_expires_at.getTime() ?? 0) - (session?.created_at.getTime() ?? 0);
    expect(idle).toBe(7 * 24 * 60 * 60 * 1000);
    expect(absolute).toBe(30 * 24 * 60 * 60 * 1000);

    const requestId = requestIdOf(response);
    const audits = await auditRowsFor(requestId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: userId,
      action: 'auth.signup',
      target_type: 'user',
      target_id: userId,
      outcome: 'SUCCESS',
      metadata: {
        scope: 'signup',
        privacy_notice_version: config.privacyNoticeVersion,
      },
    });
    expect(
      audits[0]?.address_hash?.equals(
        rateLimitAddressHash(config.rateLimitHmacKey, '127.0.0.1'),
      ),
    ).toBe(true);
    for (const key of Object.keys(audits[0]?.metadata ?? {})) {
      expect(AUDIT_METADATA_KEYS).toContain(key);
    }
  });

  it('accepts optional reportingCurrency and timeZone, default of LKR/UTC and duplicates case-insensitively', async () => {
    const username = `Pref_${uniqueSuffix()}`;
    const custom = await signupUser(server, config, {
      username,
      reportingCurrency: 'USD',
      timeZone: 'Asia/Colombo',
    });
    expect(custom.response.body.user).toMatchObject({
      reportingCurrency: 'USD',
      timeZone: 'Asia/Colombo',
    });

    const duplicate = await request(server)
      .post('/api/v1/auth/signup')
      .set('Origin', config.appOrigin)
      .send({
        username: username.toLowerCase(),
        password: STRONG_PASSWORD,
        adultConfirmed: true,
        termsVersion: config.termsVersion,
        privacyNoticeVersion: config.privacyNoticeVersion,
      });
    expect(duplicate.status).toBe(409);
    await expect(withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM users WHERE lower(username) = lower($1)',
        [username],
      );
      return result.rows[0]?.count;
    })).resolves.toBe(1);
    const dupBody = duplicate.body as { error: { code: string; requestId: string } };
    expect(dupBody.error.code).toBe('USERNAME_TAKEN');
    expect(dupBody.error.requestId).toBe(requestIdOf(duplicate));
  });

  it('enforces signup validation and D1 rules with 422 on the right fields without echoing secrets', async () => {
    const checks: Array<{ body: Record<string, unknown>; path: string; code: string }> = [
      {
        body: { password: 'too short' },
        path: 'password',
        code: 'PASSWORD_TOO_SHORT',
      },
      {
        body: { username: 'D1User_1', password: 'my D1User_1 passphrase' },
        path: 'password',
        code: 'PASSWORD_CONTAINS_USERNAME',
      },
      {
        body: { password: 'passwordpassword' },
        path: 'password',
        code: 'PASSWORD_TOO_COMMON',
      },
      {
        body: { password: 'a'.repeat(65) },
        path: 'password',
        code: 'PASSWORD_TOO_LONG',
      },
      {
        body: { adultConfirmed: false },
        path: 'adultConfirmed',
        code: 'ADULT_CONFIRMATION_REQUIRED',
      },
      {
        body: { termsVersion: 'old-terms' },
        path: 'termsVersion',
        code: 'VERSION_MISMATCH',
      },
      {
        body: { privacyNoticeVersion: 'old-privacy' },
        path: 'privacyNoticeVersion',
        code: 'VERSION_MISMATCH',
      },
      {
        body: { timeZone: '+05:30' },
        path: 'timeZone',
        code: 'INVALID_TIME_ZONE',
      },
      {
        body: { reportingCurrency: 'ZZZ' },
        path: 'reportingCurrency',
        code: 'UNSUPPORTED_CURRENCY',
      },
      {
        body: { username: 'ab' },
        path: 'username',
        code: 'USERNAME_INVALID_FORMAT',
      },
      {
        body: { username: 'Admin' },
        path: 'username',
        code: 'USERNAME_RESERVED',
      },
      {
        body: { email: 'not-allowed@example.test' },
        path: 'email',
        code: 'UNKNOWN_FIELD',
      },
    ];

    for (const check of checks) {
      await resetIdentityTestState();
      const username = (check.body['username'] as string | undefined) ?? `Valid_${uniqueSuffix()}`;
      const password = (check.body['password'] as string | undefined) ?? STRONG_PASSWORD;
      const response = await request(server)
        .post('/api/v1/auth/signup')
        .set('Origin', config.appOrigin)
        .send({
          username,
          password,
          adultConfirmed: true,
          termsVersion: config.termsVersion,
          privacyNoticeVersion: config.privacyNoticeVersion,
          ...check.body,
        });
      expect(response.status).toBe(422);
      const body = response.body as {
        error: { code: string; requestId: string; fields?: Array<{ path: string; code: string; message: string }> };
      };
      expect(body.error.code).toBe('VALIDATION_FAILED');
      expect(body.error.requestId).toBe(requestIdOf(response));
      expect(body.error.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: check.path, code: check.code }),
        ]),
      );
      if (check.path === 'password' && typeof check.body['password'] === 'string') {
        expect(JSON.stringify(body.error.fields)).not.toContain(check.body['password'] as string);
      }
    }

    const count = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM users WHERE username = ANY($1::text[])',
        [['D1User_1', 'ab', 'Admin']],
      );
      return result.rows[0]?.count;
    });
    expect(count).toBe(0);
  });

  it('limits signup to 5 per address per hour and blocked requests do not increment counters', async () => {
    const names: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const username = `Limit_${uniqueSuffix()}`;
      names.push(username);
      const response = await request(server)
        .post('/api/v1/auth/signup')
        .set('Origin', config.appOrigin)
        .send({
          username,
          password: STRONG_PASSWORD,
          adultConfirmed: true,
          termsVersion: config.termsVersion,
          privacyNoticeVersion: config.privacyNoticeVersion,
        });
      expect(response.status).toBe(201);
    }

    const blocked = await request(server)
      .post('/api/v1/auth/signup')
      .set('Origin', config.appOrigin)
      .send({
        username: `Limit_${uniqueSuffix()}`,
        password: STRONG_PASSWORD,
        adultConfirmed: true,
        termsVersion: config.termsVersion,
        privacyNoticeVersion: config.privacyNoticeVersion,
      });
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3600);

    const again = await request(server)
      .post('/api/v1/auth/signup')
      .set('Origin', config.appOrigin)
      .send({
        username: `Limit_${uniqueSuffix()}`,
        password: STRONG_PASSWORD,
        adultConfirmed: true,
        termsVersion: config.termsVersion,
        privacyNoticeVersion: config.privacyNoticeVersion,
      });
    expect(again.status).toBe(429);

    const state = await withOwnerClient(async (client) => {
      const rows = await client.query<{ scope: string; count: number; blocked_until: Date | null }>(
        `SELECT scope, count, blocked_until FROM auth_rate_limits
          WHERE scope LIKE 'signup.address.%' ORDER BY scope`,
      );
      const userCount = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM users WHERE username = ANY($1::text[])',
        [names],
      );
      const extra = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM users WHERE username LIKE 'Limit_%'`,
      );
      return { rows: rows.rows, userCount: userCount.rows[0]?.count, total: extra.rows[0]?.count };
    });
    expect(state.userCount).toBe(5);
    expect(state.total).toBe(5);
    const hour = state.rows.find((row) => row.scope === 'signup.address.hour');
    const day = state.rows.find((row) => row.scope === 'signup.address.day');
    expect(hour?.count).toBe(5);
    expect(day?.count).toBe(5);
    expect(hour?.blocked_until).not.toBeNull();
  });

  it('signs in with a new session, old session remains valid, and reauthenticated_at is set', async () => {
    const user = await signupUser(server, config);
    const response = await signin(server, config, user.username, user.password);
    expect(response.status).toBe(200);
    const body = response.body as {
      user: { id: string; username: string };
      csrfToken: string;
      deletionCancelled: boolean;
      recoveryCodes: string[] | null;
    };
    expect(body.user).toMatchObject({ id: user.userId, username: user.username });
    expect(body.deletionCancelled).toBe(false);
    expect(body.recoveryCodes).toBeNull();
    expect(body.csrfToken).toMatch(BASE64URL_REGEX);
    const setCookie = findSetCookie(response, '__Host-seer_session');
    expect(setCookie).toBeDefined();
    const newToken = cookieValue(setCookie as string);
    expect(newToken).not.toBe(user.token);
    expect(body.csrfToken).toBe(deriveCsrfToken(config.sessionServerKey, newToken));

    const sessions = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
        [user.userId],
      );
      return result.rows[0]?.count;
    });
    expect(sessions).toBe(2);

    const oldSession = await request(server)
      .get('/api/v1/session')
      .set('Cookie', user.cookie);
    expect(oldSession.status).toBe(200);
    const newSession = await request(server)
      .get('/api/v1/session')
      .set('Cookie', `__Host-seer_session=${newToken}`);
    expect(newSession.status).toBe(200);
    const view = newSession.body as { reauthenticatedUntil: string | null; csrfToken: string };
    expect(view.csrfToken).toBe(body.csrfToken);
    expect(view.reauthenticatedUntil).not.toBeNull();
    expect(Number.isNaN(Date.parse(view.reauthenticatedUntil as string))).toBe(false);
  });

  it('returns identical 401 responses for known and unknown usernames and similar timing', async () => {
    const user = await signupUser(server, config);
    // Warm up the lazy dummy hash generation (and record one failure on a throwaway bucket).
    const warmup = await signin(server, config, `Warm_${uniqueSuffix()}`, 'warmup wrong password');
    expect(warmup.status).toBe(401);

    const knownTimes: number[] = [];
    const unknownTimes: number[] = [];
    let knownBody: unknown;
    let unknownBody: unknown;
    for (let trial = 0; trial < 4; trial += 1) {
      const startKnown = process.hrtime.bigint();
      const known = await signin(server, config, user.username, `wrong password ${trial}`);
      knownTimes.push(Number(process.hrtime.bigint() - startKnown) / 1e6);
      expect(known.status).toBe(401);
      expect(known.headers['set-cookie']).toBeUndefined();
      knownBody = withoutRequestId(known.body);

      const startUnknown = process.hrtime.bigint();
      const unknown = await signin(server, config, `Missing_${uniqueSuffix()}`, `wrong password ${trial}`);
      unknownTimes.push(Number(process.hrtime.bigint() - startUnknown) / 1e6);
      expect(unknown.status).toBe(401);
      expect(unknown.headers['set-cookie']).toBeUndefined();
      unknownBody = withoutRequestId(unknown.body);
    }

    expect(knownBody).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'The credentials are not valid.' },
    });
    expect(unknownBody).toEqual(knownBody);

    // Ill-formatted candidates use the dummy path for known users too and return the same 401.
    const knownShort = await signin(server, config, user.username, 'short');
    const unknownShort = await signin(server, config, `Missing_${uniqueSuffix()}`, 'short');
    expect(knownShort.status).toBe(401);
    expect(unknownShort.status).toBe(401);
    expect(withoutRequestId(knownShort.body)).toEqual(withoutRequestId(unknownShort.body));

    const median = (values: number[]): number =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
    const knownMedian = median(knownTimes);
    const unknownMedian = median(unknownTimes);
    const delta = Math.abs(knownMedian - unknownMedian);
    console.log(
      `signin enumeration timing: known median=${knownMedian.toFixed(2)}ms unknown median=${unknownMedian.toFixed(2)}ms delta=${delta.toFixed(2)}ms`,
    );
    expect(delta).toBeLessThan(100);
  });

  it('applies the shared progressive sign-in delay with 429 Retry-After and delayed audit', async () => {
    const user = await signupUser(server, config);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await signin(server, config, user.username, `wrong password ${attempt}`);
      expect(wrong.status).toBe(401);
    }

    const bucketBefore = await withOwnerClient(async (client) => {
      const result = await client.query<{ failed_logins: number; next_allowed_at: Date | null }>(
        `SELECT failed_logins, next_allowed_at
           FROM sign_in_attempt_buckets
          ORDER BY last_failed_at DESC LIMIT 1`,
      );
      return result.rows[0];
    });
    expect(bucketBefore?.failed_logins).toBe(5);
    expect(bucketBefore?.next_allowed_at).not.toBeNull();

    const delayed = await signin(server, config, user.username, STRONG_PASSWORD);
    expect(delayed.status).toBe(429);
    const delayedBody = delayed.body as { error: { code: string } };
    expect(delayedBody.error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(delayed.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(4);

    const delayedAudit = await auditRowsFor(requestIdOf(delayed));
    expect(delayedAudit).toHaveLength(1);
    expect(delayedAudit[0]).toMatchObject({
      action: 'auth.signin.delayed',
      target_type: 'user',
      outcome: 'DENIED',
      metadata: { reason_code: 'RATE_LIMITED' },
    });

    const bucketAfter = await withOwnerClient(async (client) => {
      const result = await client.query<{ failed_logins: number; next_allowed_at: Date | null }>(
        `SELECT failed_logins, next_allowed_at
           FROM sign_in_attempt_buckets
          ORDER BY last_failed_at DESC LIMIT 1`,
      );
      return result.rows[0];
    });
    expect(bucketAfter?.failed_logins).toBe(5);
    expect(bucketAfter?.next_allowed_at?.getTime()).toBe(bucketBefore?.next_allowed_at?.getTime());
  });

  it('limits sign-in to 30 per address per minute with 429 Retry-After and blocked attempts do not increment counters', async () => {
    // Fixed windows are anchored to the UTC minute; start clear of a rollover so the 30 attempts
    // below stay in one minute window.
    const msIntoMinute = Date.now() % 60_000;
    if (msIntoMinute > 50_000) {
      await new Promise((resolve) => setTimeout(resolve, 60_000 - msIntoMinute + 100));
    }

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await signin(
        server,
        config,
        `Missing_${uniqueSuffix()}`,
        `wrong password candidate ${attempt}`,
      );
      expect(response.status).toBe(401);
      expect(response.headers['set-cookie']).toBeUndefined();
    }

    const blocked = await signin(server, config, `Missing_${uniqueSuffix()}`, 'wrong password candidate');
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['set-cookie']).toBeUndefined();
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3600);

    const blockedAgain = await signin(
      server,
      config,
      `Missing_${uniqueSuffix()}`,
      'wrong password candidate',
    );
    expect(blockedAgain.status).toBe(429);
    expect((blockedAgain.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfterAgain = Number(blockedAgain.headers['retry-after']);
    expect(Number.isInteger(retryAfterAgain)).toBe(true);
    expect(retryAfterAgain).toBeGreaterThanOrEqual(1);

    const state = await withOwnerClient(async (client) => {
      const rows = await client.query<{ scope: string; count: number; blocked_until: Date | null }>(
        `SELECT scope, count, blocked_until FROM auth_rate_limits
          WHERE scope LIKE 'signin.address.%' ORDER BY scope`,
      );
      const buckets = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sign_in_attempt_buckets',
      );
      const audits = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE request_id = ANY($1::uuid[])',
        [[requestIdOf(blocked), requestIdOf(blockedAgain)]],
      );
      return {
        rows: rows.rows,
        buckets: buckets.rows[0]?.count,
        audits: audits.rows[0]?.count,
      };
    });
    const minute = state.rows.find((row) => row.scope === 'signin.address.minute');
    const hour = state.rows.find((row) => row.scope === 'signin.address.hour');
    expect(minute?.count).toBe(30);
    expect(minute?.blocked_until).not.toBeNull();
    expect(hour?.count).toBe(30);
    expect(hour?.blocked_until).toBeNull();
    expect(state.buckets).toBe(30);
    expect(state.audits).toBe(0);
  }, 120_000);

  it('returns 429 Retry-After 1 when an Argon2 permit cannot be acquired', async () => {
    const permitApp = await createIdentityTestApp(
      integrationApiConfig({
        argon2: {
          memoryKiB: 32768,
          iterations: 3,
          parallelism: 1,
          maxConcurrent: 1,
          permitWaitMs: 1,
        },
      }),
    );
    try {
      const user = await signupUser(permitApp.server, permitApp.config);
      const [first, second] = await Promise.all([
        signin(permitApp.server, permitApp.config, user.username, user.password),
        signin(permitApp.server, permitApp.config, user.username, user.password),
      ]);
      const responses = [first, second];
      const limited = responses.filter((response) => response.status === 429);
      const ok = responses.filter((response) => response.status === 200);
      expect(limited).toHaveLength(1);
      expect(ok).toHaveLength(1);
      expect((limited[0]?.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      expect(limited[0]?.headers['retry-after']).toBe('1');
    } finally {
      await permitApp.close();
    }
  });

  it('cancels deletion during grace on signin with fresh recovery codes and deletionCancelled true', async () => {
    const user = await signupUser(server, config);
    const oldHashRows = await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = t.req, deletion_effective_at = t.req + interval '30 days'
           FROM (SELECT now() - interval '1 day' AS req) t
          WHERE id = $1`,
        [user.userId],
      );
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM recovery_codes WHERE user_id = $1 AND revoked_at IS NULL',
        [user.userId],
      );
      return result.rows[0]?.count;
    });
    expect(oldHashRows).toBe(10);

    const response = await signin(server, config, user.username, user.password);
    expect(response.status).toBe(200);
    const body = response.body as {
      deletionCancelled: boolean;
      recoveryCodes: string[] | null;
      csrfToken: string;
    };
    expect(body.deletionCancelled).toBe(true);
    expect(body.recoveryCodes).toHaveLength(10);
    for (const code of body.recoveryCodes ?? []) expect(code).toMatch(RECOVERY_CODE_REGEX);
    expect(findSetCookie(response, '__Host-seer_session')).toBeDefined();

    const db = await withOwnerClient(async (client) => {
      const userRow = await client.query<{
        deletion_requested_at: Date | null;
        deletion_effective_at: Date | null;
      }>('SELECT deletion_requested_at, deletion_effective_at FROM users WHERE id = $1', [
        user.userId,
      ]);
      const active = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM recovery_codes WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL',
        [user.userId],
      );
      return {
        deletionRequestedAt: userRow.rows[0]?.deletion_requested_at,
        deletionEffectiveAt: userRow.rows[0]?.deletion_effective_at,
        activeCodes: active.rows[0]?.count,
      };
    });
    expect(db.deletionRequestedAt).toBeNull();
    expect(db.deletionEffectiveAt).toBeNull();
    expect(db.activeCodes).toBe(10);

    const audits = await auditRowsFor(requestIdOf(response));
    expect(audits.map((row) => row.action)).toEqual([
      'privacy.deletion.cancel',
      'auth.signin.success',
    ]);
    expect(audits[0]).toMatchObject({
      actor_id: user.userId,
      target_id: user.userId,
      outcome: 'SUCCESS',
      metadata: { reason_code: 'PASSWORD_SIGNIN' },
    });
  });

  it('returns identical 401s for a suspended username and an unknown username with the same timing', async () => {
    const user = await signupUser(server, config);
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = t.req, deletion_effective_at = t.req + interval '30 days'
           FROM (SELECT now() - interval '31 days' AS req) t
          WHERE id = $1`,
        [user.userId],
      );
    });

    const wrongSuspendedTimes: number[] = [];
    const wrongUnknownTimes: number[] = [];
    let wrongSuspendedBody: unknown;
    let wrongUnknownBody: unknown;
    let lastWrongSuspendedRequestId = '';
    for (let trial = 0; trial < 3; trial += 1) {
      const startSuspended = process.hrtime.bigint();
      const wrongSuspended = await signin(
        server,
        config,
        user.username,
        `wrong password ${trial}`,
      );
      wrongSuspendedTimes.push(Number(process.hrtime.bigint() - startSuspended) / 1e6);
      expect(wrongSuspended.status).toBe(401);
      expect(wrongSuspended.headers['set-cookie']).toBeUndefined();
      wrongSuspendedBody = withoutRequestId(wrongSuspended.body);
      lastWrongSuspendedRequestId = requestIdOf(wrongSuspended);

      const startUnknown = process.hrtime.bigint();
      const wrongUnknown = await signin(
        server,
        config,
        `Missing_${uniqueSuffix()}`,
        `wrong password ${trial}`,
      );
      wrongUnknownTimes.push(Number(process.hrtime.bigint() - startUnknown) / 1e6);
      expect(wrongUnknown.status).toBe(401);
      expect(wrongUnknown.headers['set-cookie']).toBeUndefined();
      wrongUnknownBody = withoutRequestId(wrongUnknown.body);
    }
    expect(wrongSuspendedBody).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'The credentials are not valid.' },
    });
    expect(wrongUnknownBody).toEqual(wrongSuspendedBody);

    const suspendedShort = await signin(server, config, user.username, 'short');
    const unknownShort = await signin(server, config, `Missing_${uniqueSuffix()}`, 'short');
    expect(suspendedShort.status).toBe(401);
    expect(unknownShort.status).toBe(401);
    expect(withoutRequestId(suspendedShort.body)).toEqual(withoutRequestId(unknownShort.body));

    const median = (values: number[]): number =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
    const suspendedMedian = median(wrongSuspendedTimes);
    const unknownMedian = median(wrongUnknownTimes);
    expect(Math.abs(suspendedMedian - unknownMedian)).toBeLessThan(100);

    const wrongAudit = await auditRowsFor(lastWrongSuspendedRequestId);
    expect(wrongAudit).toHaveLength(1);
    expect(wrongAudit[0]).toMatchObject({
      action: 'auth.signin.failure',
      actor_id: user.userId,
      target_type: 'user',
      target_id: user.userId,
      outcome: 'FAILURE',
      metadata: { reason_code: 'INVALID_CREDENTIALS' },
    });
  });

  it('returns 423 PROFILE_SUSPENDED after deletion grace only for a valid password, without a session, cookie, recovery codes or audit row', async () => {
    const user = await signupUser(server, config);
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = t.req, deletion_effective_at = t.req + interval '30 days'
           FROM (SELECT now() - interval '31 days' AS req) t
          WHERE id = $1`,
        [user.userId],
      );
    });
    const before = await withOwnerClient(async (client) => {
      const sessions = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
        [user.userId],
      );
      const codes = await client.query<{ code_hash: Buffer }>(
        'SELECT code_hash FROM recovery_codes WHERE user_id = $1 ORDER BY id',
        [user.userId],
      );
      return {
        sessions: sessions.rows[0]?.count,
        codeHashes: codes.rows.map((row) => row.code_hash.toString('hex')),
      };
    });
    expect(before.sessions).toBe(1);
    expect(before.codeHashes).toHaveLength(10);

    const usernameHash = rateLimitUsernameHash(config.rateLimitHmacKey, user.username);
    const wrong = await signin(server, config, user.username, 'wrong password candidate');
    expect(wrong.status).toBe(401);
    expect((wrong.body as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');
    expect(wrong.headers['set-cookie']).toBeUndefined();
    const bucketAfterWrong = await withOwnerClient(async (client) => {
      const result = await client.query<{ failed_logins: number }>(
        'SELECT failed_logins FROM sign_in_attempt_buckets WHERE username_hash = $1',
        [usernameHash],
      );
      return result.rows[0]?.failed_logins;
    });
    expect(bucketAfterWrong).toBe(1);

    const response = await signin(server, config, user.username, user.password);
    expect(response.status).toBe(423);
    expect((response.body as { error: { code: string } }).error.code).toBe(
      'PROFILE_SUSPENDED',
    );
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(findSetCookie(response, '__Host-seer_session')).toBeUndefined();
    expect(await auditRowsFor(requestIdOf(response))).toHaveLength(0);

    const after = await withOwnerClient(async (client) => {
      const sessions = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
        [user.userId],
      );
      const codes = await client.query<{ code_hash: Buffer }>(
        'SELECT code_hash FROM recovery_codes WHERE user_id = $1 ORDER BY id',
        [user.userId],
      );
      const userRow = await client.query<{
        deletion_requested_at: Date | null;
        deletion_effective_at: Date | null;
      }>('SELECT deletion_requested_at, deletion_effective_at FROM users WHERE id = $1', [
        user.userId,
      ]);
      const buckets = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sign_in_attempt_buckets WHERE username_hash = $1',
        [usernameHash],
      );
      return {
        sessions: sessions.rows[0]?.count,
        codeHashes: codes.rows.map((row) => row.code_hash.toString('hex')),
        deletionRequestedAt: userRow.rows[0]?.deletion_requested_at,
        deletionEffectiveAt: userRow.rows[0]?.deletion_effective_at,
        bucketRows: buckets.rows[0]?.count,
      };
    });
    expect(after.sessions).toBe(before.sessions);
    expect(after.codeHashes).toEqual(before.codeHashes);
    expect(after.deletionRequestedAt).toBeInstanceOf(Date);
    expect(after.deletionEffectiveAt).toBeInstanceOf(Date);
    // The valid-credential suspended attempt reset its own failure bucket (recordSuccess).
    expect(after.bucketRows).toBe(0);
  });

  it('cancels a pending device reset on a successful signin', async () => {
    const user = await signupUser(server, config);
    const resetId = await withOwnerClient(async (client) => {
      const device = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Phone', 'iOS', $2, now() + interval '90 days') RETURNING id`,
        [user.userId, hashToken('device-token-fixture')],
      );
      const deviceId = device.rows[0]?.id;
      const reset = await client.query<{ id: string }>(
        `INSERT INTO device_reset_requests
           (user_id, device_id, status, created_at, effective_at, expires_at)
         VALUES ($1, $2, 'PENDING', now() - interval '1 hour',
                 now() - interval '1 hour' + interval '48 hours',
                 now() - interval '1 hour' + interval '9 days')
         RETURNING id`,
        [user.userId, deviceId],
      );
      return reset.rows[0]?.id;
    });
    expect(resetId).toMatch(UUID_REGEX);

    const response = await signin(server, config, user.username, user.password);
    expect(response.status).toBe(200);
    const db = await withOwnerClient(async (client) => {
      const result = await client.query<{
        status: string;
        cancel_reason: string | null;
        cancelled_by_session_id: string | null;
        cancelled_at: Date | null;
      }>(
        `SELECT status, cancel_reason, cancelled_by_session_id::text AS cancelled_by_session_id,
                cancelled_at FROM device_reset_requests WHERE id = $1`,
        [resetId],
      );
      return result.rows[0];
    });
    expect(db).toMatchObject({
      status: 'CANCELLED',
      cancel_reason: 'PASSWORD_SIGNIN',
      cancelled_by_session_id: null,
    });
    expect(db?.cancelled_at).toBeInstanceOf(Date);
    const audits = await auditRowsFor(requestIdOf(response));
    expect(audits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'auth.device_reset.cancel',
          target_type: 'device_reset_request',
          target_id: resetId,
          metadata: { reason_code: 'PASSWORD_SIGNIN' },
        }),
        expect.objectContaining({ action: 'auth.signin.success' }),
      ]),
    );
  });

  it('runs the full recovery flow: use, single-use, rotation, revocations, no session and cleared cookies', async () => {
    const user = await signupUser(server, config);
    const seed = await withOwnerClient(async (client) => {
      const device = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Phone', 'iOS', $2, now() + interval '90 days') RETURNING id`,
        [user.userId, hashToken('device-token-recovery')],
      );
      const reset = await client.query<{ id: string }>(
        `INSERT INTO device_reset_requests
           (user_id, device_id, status, created_at, effective_at, expires_at)
         VALUES ($1, $2, 'PENDING', now() - interval '1 hour',
                 now() - interval '1 hour' + interval '48 hours',
                 now() - interval '1 hour' + interval '9 days')
         RETURNING id`,
        [user.userId, device.rows[0]?.id],
      );
      const hashBefore = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [user.userId],
      );
      return { deviceId: device.rows[0]?.id, resetId: reset.rows[0]?.id, hashBefore: hashBefore.rows[0]?.password_hash };
    });

    const newPassword = 'second quiet river lantern 7913';
    const recovery = await request(server)
      .post('/api/v1/auth/recovery')
      .set('Origin', config.appOrigin)
      .send({
        username: user.username,
        recoveryCode: (user.recoveryCodes[0] as string).toLowerCase(),
        newPassword,
      });
    expect(recovery.status).toBe(200);
    const body = recovery.body as { recoveryCodes: string[] };
    expect(Object.keys(body)).toEqual(['recoveryCodes']);
    expect(body.recoveryCodes).toHaveLength(10);
    for (const code of body.recoveryCodes) {
      expect(code).toMatch(RECOVERY_CODE_REGEX);
      expect(user.recoveryCodes).not.toContain(code);
    }
    const setCookies = getSetCookies(recovery);
    const clearedSession = setCookies.find((value) =>
      value.startsWith('__Host-seer_session=;'),
    );
    const clearedDevice = setCookies.find((value) => value.startsWith('__Host-seer_device=;'));
    expect(clearedSession).toContain('Max-Age=0');
    expect(clearedSession).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect(clearedSession).toContain('Secure');
    expect(clearedSession).toContain('HttpOnly');
    expect(clearedSession).toContain('SameSite=Lax');
    expect(clearedSession).toContain('Path=/');
    expect(clearedDevice).toContain('Max-Age=0');
    expect(setCookies.some((value) => value.startsWith('__Host-seer_session=') && cookieValue(value) !== '')).toBe(false);

    const db = await withOwnerClient(async (client) => {
      const codes = await client.query<{
        code_hash: Buffer;
        used_at: Date | null;
        revoked_at: Date | null;
      }>('SELECT code_hash, used_at, revoked_at FROM recovery_codes WHERE user_id = $1', [
        user.userId,
      ]);
      const sessions = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1 AND revoked_at IS NULL',
        [user.userId],
      );
      const devices = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM trusted_devices WHERE user_id = $1 AND revoked_at IS NULL',
        [user.userId],
      );
      const reset = await client.query<{
        status: string;
        cancel_reason: string | null;
        cancelled_at: Date | null;
      }>(
        'SELECT status, cancel_reason, cancelled_at FROM device_reset_requests WHERE id = $1',
        [seed.resetId],
      );
      const userRow = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [user.userId],
      );
      return {
        codes: codes.rows,
        activeSessions: sessions.rows[0]?.count,
        activeDevices: devices.rows[0]?.count,
        reset: reset.rows[0],
        hashAfter: userRow.rows[0]?.password_hash,
      };
    });
    expect(db.activeSessions).toBe(0);
    expect(db.activeDevices).toBe(0);
    expect(db.reset).toMatchObject({ status: 'CANCELLED', cancel_reason: 'RECOVERY_CODE' });
    expect(db.reset?.cancelled_at).toBeInstanceOf(Date);
    expect(db.hashAfter).not.toBe(seed.hashBefore);
    const usedHash = hashRecoveryCode(user.recoveryCodes[0] as string, config.recoveryPepper);
    const usedRow = db.codes.find((row) => row.code_hash.equals(usedHash));
    expect(usedRow?.used_at).not.toBeNull();
    expect(usedRow?.revoked_at).toBeNull();
    const activeRows = db.codes.filter((row) => row.used_at === null && row.revoked_at === null);
    expect(activeRows).toHaveLength(10);
    for (const code of body.recoveryCodes) {
      expect(
        activeRows.some((row) =>
          row.code_hash.equals(hashRecoveryCode(code, config.recoveryPepper)),
        ),
      ).toBe(true);
    }

    const audits = await auditRowsFor(requestIdOf(recovery));
    expect(audits.map((row) => row.action)).toEqual([
      'auth.device_reset.cancel',
      'auth.recovery_code.use',
    ]);
    expect(audits[1]).toMatchObject({
      actor_id: user.userId,
      target_type: 'user',
      target_id: user.userId,
      outcome: 'SUCCESS',
    });

    // Single-use: the consumed code cannot be used again.
    const reuse = await request(server)
      .post('/api/v1/auth/recovery')
      .set('Origin', config.appOrigin)
      .send({
        username: user.username,
        recoveryCode: user.recoveryCodes[0],
        newPassword: 'third quiet river lantern 1111',
      });
    expect(reuse.status).toBe(401);
    expect((reuse.body as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');

    // Old session is revoked; old password fails; new password signs in.
    const oldSession = await request(server)
      .get('/api/v1/session')
      .set('Cookie', user.cookie);
    expect(oldSession.status).toBe(401);
    const oldPassword = await signin(server, config, user.username, user.password);
    expect(oldPassword.status).toBe(401);
    const newPasswordSignin = await signin(server, config, user.username, newPassword);
    expect(newPasswordSignin.status).toBe(200);
  });

  it('returns generic recovery failures and blocks the address after 30 failures in 24 hours', async () => {
    const user = await signupUser(server, config);
    const wrongCode = generateRecoveryCodes(1)[0] as string;

    // Equivalence: known user with wrong code vs unknown user (record failures on new buckets).
    const knownFailures: number[] = [];
    const unknownFailures: number[] = [];
    let knownBody: unknown;
    let unknownBody: unknown;
    for (let trial = 0; trial < 3; trial += 1) {
      const startKnown = process.hrtime.bigint();
      const known = await request(server)
        .post('/api/v1/auth/recovery')
        .set('Origin', config.appOrigin)
        .send({ username: user.username, recoveryCode: wrongCode, newPassword: STRONG_PASSWORD });
      knownFailures.push(Number(process.hrtime.bigint() - startKnown) / 1e6);
      expect(known.status).toBe(401);
      knownBody = withoutRequestId(known.body);

      const startUnknown = process.hrtime.bigint();
      const unknown = await request(server)
        .post('/api/v1/auth/recovery')
        .set('Origin', config.appOrigin)
        .send({
          username: `Missing_${uniqueSuffix()}`,
          recoveryCode: wrongCode,
          newPassword: STRONG_PASSWORD,
        });
      unknownFailures.push(Number(process.hrtime.bigint() - startUnknown) / 1e6);
      expect(unknown.status).toBe(401);
      unknownBody = withoutRequestId(unknown.body);
    }
    expect(knownBody).toEqual({
      error: { code: 'INVALID_CREDENTIALS', message: 'The credentials are not valid.' },
    });
    expect(unknownBody).toEqual(knownBody);
    const median = (values: number[]): number =>
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
    const recoveryKnownMedian = median(knownFailures);
    const recoveryUnknownMedian = median(unknownFailures);
    const recoveryDelta = Math.abs(recoveryKnownMedian - recoveryUnknownMedian);
    console.log(
      `recovery enumeration timing: known median=${recoveryKnownMedian.toFixed(2)}ms unknown median=${recoveryUnknownMedian.toFixed(2)}ms delta=${recoveryDelta.toFixed(2)}ms`,
    );
    expect(recoveryDelta).toBeLessThan(50);

    // Clean failure state and drive 30 failures to trigger the 1-hour address block.
    await resetIdentityTestState();
    const requestIds: string[] = [];
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const wrong = await request(server)
        .post('/api/v1/auth/recovery')
        .set('Origin', config.appOrigin)
        .send({
          username: user.username,
          recoveryCode: wrongCode,
          newPassword: STRONG_PASSWORD,
        });
      expect(wrong.status).toBe(401);
      requestIds.push(requestIdOf(wrong));
    }

    const blocked = await request(server)
      .post('/api/v1/auth/recovery')
      .set('Origin', config.appOrigin)
      .send({
        username: user.username,
        recoveryCode: wrongCode,
        newPassword: STRONG_PASSWORD,
      });
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3600);

    const state = await withOwnerClient(async (client) => {
      const attempts = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM recovery_code_attempts',
      );
      const block = await client.query<{ count: number; blocked_until: Date | null }>(
        `SELECT count, blocked_until FROM auth_rate_limits
          WHERE scope = 'recovery.entry.address.block'`,
      );
      const audits = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE request_id = ANY($1::uuid[])',
        [requestIds],
      );
      return {
        attempts: attempts.rows[0]?.count,
        block: block.rows[0],
        audits: audits.rows[0]?.count,
      };
    });
    expect(state.attempts).toBe(30);
    expect(state.block?.count).toBe(30);
    expect(state.block?.blocked_until).not.toBeNull();
    expect(state.audits).toBe(30);
  });

  it('keeps failed-auth responses unchanged when the best-effort audit insert fails', async () => {
    const user = await signupUser(server, config);
    const wrongPassword = 'wrong password candidate';
    try {
      await withOwnerClient(async (client) => {
        await client.query('REVOKE INSERT ON audit_events FROM app_auth');
      });

      const signinResponse = await signin(server, config, user.username, wrongPassword);
      expect(signinResponse.status).toBe(401);
      expect((signinResponse.body as { error: { code: string } }).error.code).toBe(
        'INVALID_CREDENTIALS',
      );

      const recoveryResponse = await request(server)
        .post('/api/v1/auth/recovery')
        .set('Origin', config.appOrigin)
        .send({
          username: user.username,
          recoveryCode: generateRecoveryCodes(1)[0],
          newPassword: STRONG_PASSWORD,
        });
      expect(recoveryResponse.status).toBe(401);
      expect((recoveryResponse.body as { error: { code: string } }).error.code).toBe(
        'INVALID_CREDENTIALS',
      );

      const reauthResponse = await request(server)
        .post('/api/v1/session/reauth')
        .set('Origin', config.appOrigin)
        .set('Cookie', user.cookie)
        .set('X-CSRF-Token', user.csrf)
        .send({ password: wrongPassword });
      expect(reauthResponse.status).toBe(401);
      expect((reauthResponse.body as { error: { code: string } }).error.code).toBe(
        'INVALID_CREDENTIALS',
      );

      const ids = [
        requestIdOf(signinResponse),
        requestIdOf(recoveryResponse),
        requestIdOf(reauthResponse),
      ];
      const auditCount = await withOwnerClient(async (client) => {
        const result = await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM audit_events WHERE request_id = ANY($1::uuid[])',
          [ids],
        );
        return result.rows[0]?.count;
      });
      expect(auditCount).toBe(0);
    } finally {
      await withOwnerClient(async (client) => {
        await client.query('GRANT INSERT ON audit_events TO app_auth');
      });
    }
  });

  it('rejects missing or foreign Origin on public pre-auth routes without side effects', async () => {
    const username = `Origin_${uniqueSuffix()}`;
    const signupBody = {
      username,
      password: STRONG_PASSWORD,
      adultConfirmed: true,
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
    };
    const noOrigin = await request(server).post('/api/v1/auth/signup').send(signupBody);
    expect(noOrigin.status).toBe(403);
    expect((noOrigin.body as { error: { code: string } }).error.code).toBe('ORIGIN_REJECTED');
    const foreign = await request(server)
      .post('/api/v1/auth/signup')
      .set('Origin', 'https://evil.example.test')
      .send(signupBody);
    expect(foreign.status).toBe(403);
    expect((foreign.body as { error: { code: string } }).error.code).toBe('ORIGIN_REJECTED');

    const signinNoOrigin = await request(server)
      .post('/api/v1/auth/signin')
      .send({ username, password: STRONG_PASSWORD });
    expect(signinNoOrigin.status).toBe(403);
    expect((signinNoOrigin.body as { error: { code: string } }).error.code).toBe(
      'ORIGIN_REJECTED',
    );
    const recoveryForeign = await request(server)
      .post('/api/v1/auth/recovery')
      .set('Origin', 'https://evil.example.test')
      .send({
        username,
        recoveryCode: generateRecoveryCodes(1)[0],
        newPassword: STRONG_PASSWORD,
      });
    expect(recoveryForeign.status).toBe(403);

    const state = await withOwnerClient(async (client) => {
      const users = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM users WHERE username = $1',
        [username],
      );
      const limits = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM auth_rate_limits',
      );
      const buckets = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sign_in_attempt_buckets',
      );
      const attempts = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM recovery_code_attempts',
      );
      return {
        users: users.rows[0]?.count,
        limits: limits.rows[0]?.count,
        buckets: buckets.rows[0]?.count,
        attempts: attempts.rows[0]?.count,
      };
    });
    expect(state).toEqual({ users: 0, limits: 0, buckets: 0, attempts: 0 });
  });

  it('never writes passwords, recovery codes, session tokens or CSRF tokens to logs', async () => {
    const captured: string[] = [];
    const captureWrite = (chunk: unknown): boolean => {
      if (typeof chunk === 'string') captured.push(chunk);
      else if (chunk instanceof Uint8Array) captured.push(Buffer.from(chunk).toString('utf8'));
      return true;
    };
    const stdoutSpy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(captureWrite as typeof process.stdout.write);
    const stderrSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(captureWrite as typeof process.stderr.write);

    const secrets: string[] = [];
    try {
      const username = `Logs_${uniqueSuffix()}`;
      const p1 = 'first quiet river lantern 1111';
      const p2 = 'second quiet river lantern 2222';
      const p3 = 'third quiet river lantern 3333';
      const wrong = 'wrong password candidate 9999';
      secrets.push(p1, p2, p3, wrong);

      const signup = await request(server)
        .post('/api/v1/auth/signup')
        .set('Origin', config.appOrigin)
        .send({
          username,
          password: p1,
          adultConfirmed: true,
          termsVersion: config.termsVersion,
          privacyNoticeVersion: config.privacyNoticeVersion,
        });
      expect(signup.status).toBe(201);
      const signupBody = signup.body as { csrfToken: string; recoveryCodes: string[] };
      const token1 = cookieValue(findSetCookie(signup, '__Host-seer_session') as string);
      secrets.push(token1, signupBody.csrfToken, ...signupBody.recoveryCodes);

      const signinResponse = await signin(server, config, username, p1);
      expect(signinResponse.status).toBe(200);
      const signinBody = signinResponse.body as { csrfToken: string };
      const token2 = cookieValue(findSetCookie(signinResponse, '__Host-seer_session') as string);
      secrets.push(token2, signinBody.csrfToken);

      const reauthWrong = await request(server)
        .post('/api/v1/session/reauth')
        .set('Origin', config.appOrigin)
        .set('Cookie', `__Host-seer_session=${token2}`)
        .set('X-CSRF-Token', signinBody.csrfToken)
        .send({ password: wrong });
      expect(reauthWrong.status).toBe(401);

      const reauth = await request(server)
        .post('/api/v1/session/reauth')
        .set('Origin', config.appOrigin)
        .set('Cookie', `__Host-seer_session=${token2}`)
        .set('X-CSRF-Token', signinBody.csrfToken)
        .send({ password: p1 });
      expect(reauth.status).toBe(200);
      const reauthBody = reauth.body as { csrfToken: string };
      const token3 = cookieValue(findSetCookie(reauth, '__Host-seer_session') as string);
      secrets.push(token3, reauthBody.csrfToken);

      const change = await request(server)
        .post('/api/v1/security/password')
        .set('Origin', config.appOrigin)
        .set('Cookie', `__Host-seer_session=${token3}`)
        .set('X-CSRF-Token', reauthBody.csrfToken)
        .send({ currentPassword: p1, newPassword: p2 });
      expect(change.status).toBe(200);
      const changeBody = change.body as { csrfToken: string; recoveryCodes: string[] };
      const token4 = cookieValue(findSetCookie(change, '__Host-seer_session') as string);
      secrets.push(token4, changeBody.csrfToken, ...changeBody.recoveryCodes);

      const recoveryWrong = await request(server)
        .post('/api/v1/auth/recovery')
        .set('Origin', config.appOrigin)
        .send({
          username,
          recoveryCode: generateRecoveryCodes(1)[0],
          newPassword: p3,
        });
      expect(recoveryWrong.status).toBe(401);

      const recoveryCode = changeBody.recoveryCodes[0] as string;
      secretPush(secrets, recoveryCode);
      const recovery = await request(server)
        .post('/api/v1/auth/recovery')
        .set('Origin', config.appOrigin)
        .send({ username, recoveryCode, newPassword: p3 });
      expect(recovery.status).toBe(200);
      const recoveryBody = recovery.body as { recoveryCodes: string[] };
      secrets.push(...recoveryBody.recoveryCodes);
      secrets.push(p3);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }

    const logs = captured.join('');
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(0);
      expect(logs).not.toContain(secret);
    }
  });
});

function secretPush(list: string[], value: string): void {
  list.push(value);
}
