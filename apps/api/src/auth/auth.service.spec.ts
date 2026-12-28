import {
  HashPermitExceededError,
  deriveCsrfToken,
  generateRecoveryCodes,
  hashRecoveryCode,
  hashToken,
} from '../crypto/index.js';
import { SeerError, toSeerError } from '../common/errors/index.js';
import { AUDIT_METADATA_KEYS } from '../audit/index.js';
import { AuthService } from './auth.service.js';
import { FakeIdentityRuntime, requestMeta, testConfig } from '../../test/unit/identity-fakes.js';
import type { UserRow } from './auth.types.js';

const CONFIG = testConfig();
const LEGAL = {
  termsVersion: CONFIG.termsVersion,
  privacyNoticeVersion: CONFIG.privacyNoticeVersion,
};
const STRONG = 'quiet river lantern meadow 4821';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RESET_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function signupBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    username: 'Alice_1',
    password: STRONG,
    adultConfirmed: true,
    termsVersion: LEGAL.termsVersion,
    privacyNoticeVersion: LEGAL.privacyNoticeVersion,
    ...overrides,
  };
}

function userRow(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: USER_ID,
    username: 'Alice_1',
    password_hash: 'stored-password-hash',
    reporting_currency: 'LKR',
    time_zone: 'UTC',
    preferences: {},
    created_at: new Date('2026-06-01T12:00:00.000Z'),
    deletion_requested_at: null,
    deletion_effective_at: null,
    ...overrides,
  };
}

function setupSignupHandler(runtime: FakeIdentityRuntime): void {
  runtime.handler = (text) => {
    if (text.includes('SELECT code FROM currencies')) return { rows: [{ code: 'LKR' }] };
    if (text.includes('INSERT INTO users')) return { rows: [userRow()] };
    if (text.includes('seed_builtin_categories')) return { rows: [] };
    if (text.includes('INSERT INTO recovery_codes')) return { rows: [] };
    if (text.includes('INSERT INTO sessions')) return { rows: [{ id: SESSION_ID }] };
    return undefined;
  };
}

async function expectSeerError(promise: Promise<unknown>): Promise<SeerError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    return error as SeerError;
  }
  throw new Error('expected SeerError');
}

describe('AuthService', () => {
  describe('signup', () => {
    it('enforces signup address limits before validation or hashing', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.rateLimitDecision = { allowed: false, retryAfterSeconds: 1800, remaining: 0 };
      const service = new AuthService(runtime);

      const error = await expectSeerError(service.signup({}, requestMeta()));

      expect(error.status).toBe(429);
      expect(error.code).toBe('RATE_LIMITED');
      expect(error.retryAfterSeconds).toBe(1800);
      expect(runtime.rateLimitTargets[0]?.map((t) => t.rule.scope)).toEqual([
        'signup.address.hour',
        'signup.address.day',
      ]);
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.txCount).toBe(0);
    });

    it('rejects D1 password violations with 422 VALIDATION_FAILED on password', async () => {
      const runtime = new FakeIdentityRuntime();
      const service = new AuthService(runtime);
      const password = 'my alice_1 passphrase';

      const error = await expectSeerError(
        service.signup(signupBody({ password }), requestMeta()),
      );

      expect(error.status).toBe(422);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.fields?.[0]).toMatchObject({
        path: 'password',
        code: 'PASSWORD_CONTAINS_USERNAME',
      });
      expect(JSON.stringify(error.fields)).not.toContain(password);
      expect(runtime.hashCalls).toHaveLength(0);
      expect(runtime.txCount).toBe(0);
    });

    it('maps HashPermitExceededError to 429 RATE_LIMITED Retry-After 1', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.hashError = new HashPermitExceededError();
      const service = new AuthService(runtime);

      const error = await expectSeerError(service.signup(signupBody(), requestMeta()));
      expect(error.status).toBe(429);
      expect(error.code).toBe('RATE_LIMITED');
      expect(error.retryAfterSeconds).toBe(1);
      expect(runtime.txCount).toBe(0);
    });

    it('rejects a currency that is not in the seeded currencies table', async () => {
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('SELECT code FROM currencies')) return { rows: [] };
        return undefined;
      });
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.signup(signupBody({ reportingCurrency: 'ZZZ' }), requestMeta()),
      );
      expect(error.status).toBe(422);
      expect(error.fields?.[0]).toMatchObject({
        path: 'reportingCurrency',
        code: 'UNSUPPORTED_CURRENCY',
      });
    });

    it('creates user, seeds categories, stores hashed recovery codes and a hashed session', async () => {
      const runtime = new FakeIdentityRuntime();
      setupSignupHandler(runtime);
      const service = new AuthService(runtime);
      const meta = requestMeta();

      const { result, sessionToken } = await service.signup(signupBody(), meta);

      expect(result.user).toEqual({
        id: USER_ID,
        username: 'Alice_1',
        reportingCurrency: 'LKR',
        timeZone: 'UTC',
        preferences: {},
        createdAt: '2026-06-01T12:00:00.000Z',
      });
      expect(result.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(result.csrfToken).toBe(deriveCsrfToken(CONFIG.sessionServerKey, sessionToken));
      expect(sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(result.recoveryCodes).toHaveLength(10);
      for (const code of result.recoveryCodes) {
        expect(code).toMatch(/^[A-Z2-7]{26}$/);
      }

      const texts = runtime.queries.map((q) => q.text);
      expect(texts.some((t) => t.includes('SELECT seed_builtin_categories($1::uuid)'))).toBe(true);
      const codesInsert = runtime.queries.find((q) => q.text.includes('INSERT INTO recovery_codes'));
      expect(codesInsert?.values).toHaveLength(11);
      for (const code of result.recoveryCodes) {
        expect(JSON.stringify(codesInsert?.values)).not.toContain(code);
      }
      const sessionInsert = runtime.queries.find((q) => q.text.includes('INSERT INTO sessions'));
      expect(JSON.stringify(sessionInsert?.values)).not.toContain(sessionToken);
      expect(sessionInsert?.values[1]).toEqual(hashToken(sessionToken));

      expect(runtime.auditWithinTxEvents).toHaveLength(1);
      const audit = runtime.auditWithinTxEvents[0];
      expect(audit).toMatchObject({
        action: 'auth.signup',
        targetType: 'user',
        actorId: USER_ID,
        targetId: USER_ID,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        metadata: {
          scope: 'signup',
          privacy_notice_version: CONFIG.privacyNoticeVersion,
        },
      });
      expect(audit?.addressHash?.equals(runtime.addressHash(meta.address))).toBe(true);
      for (const key of Object.keys(audit?.metadata ?? {})) {
        expect(AUDIT_METADATA_KEYS).toContain(key);
      }
    });

    it('routes duplicate username through the constraint mapper to 409 USERNAME_TAKEN', async () => {
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('SELECT code FROM currencies')) return { rows: [{ code: 'LKR' }] };
        if (text.includes('INSERT INTO users')) {
          throw Object.assign(new Error('duplicate key secret text'), {
            code: '23505',
            constraint: 'users_username_lower_key',
          });
        }
        return undefined;
      });
      const service = new AuthService(runtime);

      let caught: unknown;
      try {
        await service.signup(signupBody(), requestMeta());
      } catch (error) {
        caught = error;
      }
      const mapped = toSeerError(caught);
      expect(mapped.status).toBe(409);
      expect(mapped.code).toBe('USERNAME_TAKEN');
      expect(mapped.message).not.toContain('secret');
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });
  });

  describe('signin', () => {
    it('returns 429 with the bucket Retry-After when delayed and audits best-effort', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.signInDelayResult = { delayed: true, retryAfterSeconds: 42, failedLogins: 6 };
      const service = new AuthService(runtime);
      const meta = requestMeta();

      const error = await expectSeerError(
        service.signin({ username: 'Alice_1', password: STRONG }, meta),
      );
      expect(error.status).toBe(429);
      expect(error.code).toBe('RATE_LIMITED');
      expect(error.retryAfterSeconds).toBe(42);
      expect(runtime.txCount).toBe(0);
      expect(runtime.auditBestEffortEvents).toEqual([
        expect.objectContaining({
          action: 'auth.signin.delayed',
          targetType: 'user',
          outcome: 'DENIED',
          requestId: meta.requestId,
          metadata: { reason_code: 'RATE_LIMITED' },
        }),
      ]);
    });

    it('uses dummy verification for unknown users and matches the known-user wrong-password response', async () => {
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM users')) return { rows: [] };
        return undefined;
      });
      const service = new AuthService(runtime);
      const unknownMeta = requestMeta();
      const unknownError = await expectSeerError(
        service.signin({ username: 'Missing_1', password: STRONG }, unknownMeta),
      );
      expect(unknownError.status).toBe(401);
      expect(unknownError.code).toBe('INVALID_CREDENTIALS');
      expect(runtime.verifyCalls).toHaveLength(1);
      const dummyHash = runtime.verifyCalls[0]?.hash;
      expect(dummyHash).toBe(runtime.hashCalls[0] ? `fake-hash:${runtime.hashCalls[0]}` : '');
      expect(runtime.recordSignInFailureCalls).toHaveLength(1);
      expect(runtime.auditBestEffortEvents[0]).toMatchObject({
        action: 'auth.signin.failure',
        actorId: null,
        targetId: null,
        outcome: 'FAILURE',
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      });

      runtime.handler = (text) =>
        text.includes('FROM users') ? { rows: [userRow()] } : undefined;
      const knownMeta = requestMeta();
      const knownError = await expectSeerError(
        service.signin({ username: 'Alice_1', password: 'wrong password candidate' }, knownMeta),
      );
      expect(knownError.status).toBe(unknownError.status);
      expect(knownError.code).toBe(unknownError.code);
      expect(knownError.message).toBe(unknownError.message);
      expect(knownError.fields).toEqual(unknownError.fields);
      expect(runtime.verifyCalls).toHaveLength(2);
      expect(runtime.verifyCalls[1]).toEqual({
        hash: 'stored-password-hash',
        password: 'wrong password candidate',
      });
      expect(runtime.recordSignInFailureCalls).toHaveLength(2);
      expect(runtime.auditBestEffortEvents[1]).toMatchObject({
        action: 'auth.signin.failure',
        actorId: USER_ID,
        targetId: USER_ID,
      });
      // Dummy hash was generated once and reused.
      expect(runtime.hashCalls).toHaveLength(1);
    });

    it('takes the dummy path for an ill-formatted candidate even for a known user', async () => {
      const runtime = new FakeIdentityRuntime((text) =>
        text.includes('FROM users') ? { rows: [userRow()] } : undefined,
      );
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.signin({ username: 'Alice_1', password: 'short' }, requestMeta()),
      );
      expect(error.status).toBe(401);
      expect(error.code).toBe('INVALID_CREDENTIALS');
      expect(runtime.verifyCalls).toHaveLength(1);
      expect(runtime.verifyCalls[0]?.hash).not.toBe('stored-password-hash');
      expect(runtime.recordSignInFailureCalls).toHaveLength(1);
    });

    it('verifies the password before returning 423 for a suspended profile', async () => {
      const runtime = new FakeIdentityRuntime();
      const now = runtime.now();
      runtime.handler = (text) =>
        text.includes('FROM users')
          ? {
              rows: [
                userRow({
                  deletion_requested_at: new Date(now - 31 * 86400_000),
                  deletion_effective_at: new Date(now - 86400_000),
                }),
              ],
            }
          : undefined;
      const service = new AuthService(runtime);

      const unknownMeta = requestMeta();
      const unknownError = await expectSeerError(
        service.signin(
          { username: 'Missing_1', password: 'wrong password candidate' },
          unknownMeta,
        ),
      );
      const wrongMeta = requestMeta();
      const wrongError = await expectSeerError(
        service.signin(
          { username: 'Alice_1', password: 'wrong password candidate' },
          wrongMeta,
        ),
      );

      expect(wrongError.status).toBe(401);
      expect(wrongError.code).toBe('INVALID_CREDENTIALS');
      expect(wrongError.status).toBe(unknownError.status);
      expect(wrongError.code).toBe(unknownError.code);
      expect(wrongError.message).toBe(unknownError.message);
      expect(wrongError.fields).toEqual(unknownError.fields);
      expect(runtime.verifyCalls).toHaveLength(2);
      expect(runtime.verifyCalls[1]).toEqual({
        hash: 'stored-password-hash',
        password: 'wrong password candidate',
      });
      expect(runtime.recordSignInFailureCalls).toHaveLength(2);
      expect(runtime.recordSignInSuccessCalls).toHaveLength(0);
      expect(runtime.auditBestEffortEvents[1]).toMatchObject({
        action: 'auth.signin.failure',
        actorId: USER_ID,
        targetId: USER_ID,
        outcome: 'FAILURE',
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      });
      expect(runtime.txCount).toBe(2);
    });

    it('returns 423 PROFILE_SUSPENDED only for a valid password, with no session, recovery codes or audit row', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.verifyResult = true;
      const now = runtime.now();
      runtime.handler = (text) =>
        text.includes('FROM users')
          ? {
              rows: [
                userRow({
                  deletion_requested_at: new Date(now - 31 * 86400_000),
                  deletion_effective_at: new Date(now - 86400_000),
                }),
              ],
            }
          : undefined;
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.signin({ username: 'Alice_1', password: STRONG }, requestMeta()),
      );
      expect(error.status).toBe(423);
      expect(error.code).toBe('PROFILE_SUSPENDED');
      expect(runtime.verifyCalls).toEqual([
        { hash: 'stored-password-hash', password: STRONG },
      ]);
      expect(runtime.recordSignInSuccessCalls).toHaveLength(1);
      expect(runtime.recordSignInFailureCalls).toHaveLength(0);
      expect(runtime.queries.some((q) => q.text.includes('INSERT INTO sessions'))).toBe(false);
      expect(runtime.queries.some((q) => q.text.includes('INSERT INTO recovery_codes'))).toBe(
        false,
      );
      expect(runtime.queries.some((q) => q.text.includes('UPDATE users'))).toBe(false);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
      expect(runtime.auditBestEffortEvents).toHaveLength(0);
      expect(runtime.txCount).toBe(1);
    });

    it('does not cancel deletion during grace when the password is wrong', async () => {
      const runtime = new FakeIdentityRuntime();
      const now = runtime.now();
      const user = userRow({
        deletion_requested_at: new Date(now - 86400_000),
        deletion_effective_at: new Date(now + 29 * 86400_000),
      });
      runtime.handler = (text) =>
        text.includes('FROM users') ? { rows: [user] } : undefined;
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.signin(
          { username: 'Alice_1', password: 'wrong password candidate' },
          requestMeta(),
        ),
      );
      expect(error.status).toBe(401);
      expect(error.code).toBe('INVALID_CREDENTIALS');
      expect(runtime.verifyCalls).toHaveLength(1);
      expect(runtime.queries.some((q) => q.text.includes('UPDATE users'))).toBe(false);
      expect(runtime.recordSignInFailureCalls).toHaveLength(1);
      expect(runtime.auditWithinTxEvents).toHaveLength(0);
    });

    it('creates a new session and audits auth.signin.success on success', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.verifyResult = true;
      const now = runtime.now();
      const user = userRow();
      runtime.handler = (text, values) => {
        if (text.includes('FROM users') && text.includes('FOR UPDATE')) {
          return { rows: [user] };
        }
        if (text.includes('FROM users')) return { rows: [user] };
        if (text.includes('UPDATE device_reset_requests')) return { rows: [] };
        if (text.includes('INSERT INTO sessions')) return { rows: [{ id: SESSION_ID }] };
        void values;
        return undefined;
      };
      const service = new AuthService(runtime);
      const meta = requestMeta();

      const { result, sessionToken } = await service.signin(
        { username: 'Alice_1', password: STRONG },
        meta,
      );

      expect(result).toEqual({
        user: {
          id: USER_ID,
          username: 'Alice_1',
          reportingCurrency: 'LKR',
          timeZone: 'UTC',
          preferences: {},
          createdAt: new Date(now).toISOString(),
        },
        csrfToken: deriveCsrfToken(CONFIG.sessionServerKey, sessionToken),
        deletionCancelled: false,
        recoveryCodes: null,
      });
      expect(runtime.recordSignInSuccessCalls).toEqual([
        { username: 'Alice_1', address: meta.address },
      ]);
      const sessionInsert = runtime.queries.find((q) =>
        q.text.includes('INSERT INTO sessions'),
      );
      expect(sessionInsert?.values[1]).toEqual(hashToken(sessionToken));
      expect(runtime.auditWithinTxEvents).toEqual([
        expect.objectContaining({
          action: 'auth.signin.success',
          targetType: 'session',
          actorId: USER_ID,
          targetId: SESSION_ID,
          outcome: 'SUCCESS',
          metadata: { method: 'PASSWORD' },
        }),
      ]);
    });

    it('cancels a pending device reset on signin', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.verifyResult = true;
      const user = userRow();
      runtime.handler = (text) => {
        if (text.includes('FROM users')) return { rows: [user] };
        if (text.includes('UPDATE device_reset_requests')) return { rows: [{ id: RESET_ID }] };
        if (text.includes('INSERT INTO sessions')) return { rows: [{ id: SESSION_ID }] };
        return undefined;
      };
      const service = new AuthService(runtime);

      await service.signin({ username: 'Alice_1', password: STRONG }, requestMeta());

      const cancel = runtime.queries.find((q) =>
        q.text.includes('UPDATE device_reset_requests'),
      );
      expect(cancel?.text).toContain("cancel_reason = 'PASSWORD_SIGNIN'");
      expect(cancel?.text).toContain("status = 'CANCELLED'");
      expect(runtime.auditWithinTxEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: 'auth.device_reset.cancel',
            targetType: 'device_reset_request',
            targetId: RESET_ID,
            outcome: 'SUCCESS',
            metadata: { reason_code: 'PASSWORD_SIGNIN' },
          }),
        ]),
      );
    });

    it('cancels deletion during grace, clears both fields and issues fresh recovery codes', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.verifyResult = true;
      const now = runtime.now();
      const user = userRow({
        deletion_requested_at: new Date(now - 86400_000),
        deletion_effective_at: new Date(now + 29 * 86400_000),
      });
      runtime.handler = (text) => {
        if (text.includes('FROM users')) return { rows: [user] };
        if (text.includes('UPDATE users SET deletion_requested_at = NULL')) return { rows: [] };
        if (text.includes('UPDATE recovery_codes SET revoked_at')) return { rows: [] };
        if (text.includes('INSERT INTO recovery_codes')) return { rows: [] };
        if (text.includes('UPDATE device_reset_requests')) return { rows: [] };
        if (text.includes('INSERT INTO sessions')) return { rows: [{ id: SESSION_ID }] };
        return undefined;
      };
      const service = new AuthService(runtime);

      const { result } = await service.signin(
        { username: 'Alice_1', password: STRONG },
        requestMeta(),
      );

      expect(result.deletionCancelled).toBe(true);
      expect(result.recoveryCodes).toHaveLength(10);
      for (const code of result.recoveryCodes ?? []) {
        expect(code).toMatch(/^[A-Z2-7]{26}$/);
      }
      const texts = runtime.queries.map((q) => q.text);
      expect(
        texts.some((t) => t.includes('UPDATE users SET deletion_requested_at = NULL')),
      ).toBe(true);
      expect(
        texts.some((t) => t.includes('UPDATE recovery_codes SET revoked_at')),
      ).toBe(true);
      expect(
        texts.some((t) => t.includes('INSERT INTO recovery_codes')),
      ).toBe(true);
      expect(runtime.auditWithinTxEvents.map((e) => e.action)).toEqual([
        'privacy.deletion.cancel',
        'auth.signin.success',
      ]);
      expect(runtime.auditWithinTxEvents[0]).toMatchObject({
        actorId: USER_ID,
        targetId: USER_ID,
        outcome: 'SUCCESS',
        metadata: { reason_code: 'PASSWORD_SIGNIN' },
      });
    });

    it('maps a verification permit error to 429 Retry-After 1 without recording a failure', async () => {
      const runtime = new FakeIdentityRuntime((text) =>
        text.includes('FROM users') ? { rows: [userRow()] } : undefined,
      );
      runtime.verifyError = new HashPermitExceededError();
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.signin({ username: 'Alice_1', password: STRONG }, requestMeta()),
      );
      expect(error.status).toBe(429);
      expect(error.retryAfterSeconds).toBe(1);
      expect(runtime.recordSignInFailureCalls).toHaveLength(0);
      expect(runtime.auditBestEffortEvents).toHaveLength(0);
    });

    it('keeps the 401 response unchanged when the best-effort failure audit throws', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.auditBestEffortThrow = new Error('audit backend down');
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.signin({ username: 'Missing_1', password: STRONG }, requestMeta()),
      );
      expect(error.status).toBe(401);
      expect(error.code).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('recovery', () => {
    function recoveryCodesFor(pepper: string): { code: string; hash: Buffer } {
      const code = generateRecoveryCodes(1)[0] as string;
      return { code, hash: hashRecoveryCode(code, pepper) };
    }

    it('returns 429 while the recovery-entry address block is active', async () => {
      const runtime = new FakeIdentityRuntime();
      runtime.recoveryBlockResult = { blocked: true, retryAfterSeconds: 600 };
      const service = new AuthService(runtime);

      const error = await expectSeerError(service.recovery({}, requestMeta()));
      expect(error.status).toBe(429);
      expect(error.code).toBe('RATE_LIMITED');
      expect(error.retryAfterSeconds).toBe(600);
      expect(runtime.txCount).toBe(0);
    });

    it('is generic across unknown usernames and wrong codes', async () => {
      const runtime = new FakeIdentityRuntime();
      const wrongCode = generateRecoveryCodes(1)[0] as string;
      const service = new AuthService(runtime);

      const unknownMeta = requestMeta();
      const unknownError = await expectSeerError(
        service.recovery(
          { username: 'Missing_1', recoveryCode: wrongCode, newPassword: STRONG },
          unknownMeta,
        ),
      );
      expect(unknownError.status).toBe(401);
      expect(unknownError.code).toBe('INVALID_CREDENTIALS');
      expect(runtime.recordRecoveryFailureCalls).toHaveLength(1);
      expect(runtime.auditBestEffortEvents[0]).toMatchObject({
        action: 'auth.recovery_code.failure',
        actorId: null,
        targetId: null,
        outcome: 'FAILURE',
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      });

      const { code } = recoveryCodesFor(CONFIG.recoveryPepper);
      runtime.handler = (text) => {
        if (text.includes('FROM users')) return { rows: [userRow()] };
        if (text.includes('FROM recovery_codes')) {
          return { rows: [{ id: '1', code_hash: hashRecoveryCode(code, CONFIG.recoveryPepper) }] };
        }
        return undefined;
      };
      const knownMeta = requestMeta();
      const knownError = await expectSeerError(
        service.recovery(
          { username: 'Alice_1', recoveryCode: wrongCode, newPassword: STRONG },
          knownMeta,
        ),
      );
      expect(knownError.status).toBe(unknownError.status);
      expect(knownError.code).toBe(unknownError.code);
      expect(knownError.message).toBe(unknownError.message);
      expect(knownError.fields).toEqual(unknownError.fields);
      expect(runtime.recordRecoveryFailureCalls).toHaveLength(2);
      expect(runtime.auditBestEffortEvents[1]).toMatchObject({
        actorId: USER_ID,
        targetId: USER_ID,
      });
    });

    it('validates newPassword with D1 only after a valid code and never consumes the code on failure', async () => {
      const { code, hash } = recoveryCodesFor(CONFIG.recoveryPepper);
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM users')) return { rows: [userRow()] };
        if (text.includes('FROM recovery_codes')) {
          return { rows: [{ id: '1', code_hash: hash }] };
        }
        return undefined;
      });
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.recovery(
          {
            username: 'Alice_1',
            recoveryCode: code.toLowerCase(),
            newPassword: 'contains Alice_1 in it',
          },
          requestMeta(),
        ),
      );
      expect(error.status).toBe(422);
      expect(error.fields?.[0]).toMatchObject({
        path: 'newPassword',
        code: 'PASSWORD_CONTAINS_USERNAME',
      });
      expect(runtime.recordRecoveryFailureCalls).toHaveLength(0);
      expect(runtime.queries.some((q) => q.text.includes('UPDATE users'))).toBe(false);
      expect(runtime.txCount).toBe(1);
    });

    it('consumes the code, rotates codes, revokes sessions/devices, updates the password and writes no session', async () => {
      const { code, hash } = recoveryCodesFor(CONFIG.recoveryPepper);
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM users')) return { rows: [userRow()] };
        if (text.includes('FROM recovery_codes') && text.includes('FOR UPDATE')) {
          return { rows: [{ id: '1' }] };
        }
        if (text.includes('FROM recovery_codes')) {
          return { rows: [{ id: '1', code_hash: hash }] };
        }
        if (text.includes('UPDATE device_reset_requests')) return { rows: [{ id: RESET_ID }] };
        return undefined;
      });
      const service = new AuthService(runtime);
      const meta = requestMeta();

      const result = await service.recovery(
        { username: 'Alice_1', recoveryCode: code.toLowerCase(), newPassword: STRONG },
        meta,
      );

      expect(result.recoveryCodes).toHaveLength(10);
      const texts = runtime.queries.map((q) => q.text);
      expect(texts.some((t) => t.includes('UPDATE recovery_codes SET used_at'))).toBe(true);
      expect(texts.some((t) => t.includes('UPDATE recovery_codes SET revoked_at'))).toBe(true);
      expect(texts.some((t) => t.includes('UPDATE users SET password_hash'))).toBe(true);
      expect(
        texts.some(
          (t) => t.includes('UPDATE sessions SET revoked_at') && t.includes('user_id = $1'),
        ),
      ).toBe(true);
      expect(
        texts.some(
          (t) => t.includes('UPDATE trusted_devices SET revoked_at') && t.includes('user_id = $1'),
        ),
      ).toBe(true);
      expect(texts.some((t) => t.includes('INSERT INTO sessions'))).toBe(false);
      const passwordUpdate = runtime.queries.find((q) =>
        q.text.includes('UPDATE users SET password_hash'),
      );
      expect(passwordUpdate?.values[1]).toBe(`fake-hash:${STRONG}`);
      expect(runtime.auditWithinTxEvents.map((e) => e.action)).toEqual([
        'auth.device_reset.cancel',
        'auth.recovery_code.use',
      ]);
      expect(runtime.auditWithinTxEvents[1]).toMatchObject({
        action: 'auth.recovery_code.use',
        targetType: 'user',
        actorId: USER_ID,
        targetId: USER_ID,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
      });
    });

    it('maps recovery hash permit errors to 429', async () => {
      const { code, hash } = recoveryCodesFor(CONFIG.recoveryPepper);
      const runtime = new FakeIdentityRuntime((text) => {
        if (text.includes('FROM users')) return { rows: [userRow()] };
        if (text.includes('FROM recovery_codes')) {
          return { rows: [{ id: '1', code_hash: hash }] };
        }
        return undefined;
      });
      runtime.hashError = new HashPermitExceededError();
      const service = new AuthService(runtime);

      const error = await expectSeerError(
        service.recovery(
          { username: 'Alice_1', recoveryCode: code, newPassword: STRONG },
          requestMeta(),
        ),
      );
      expect(error.status).toBe(429);
      expect(error.retryAfterSeconds).toBe(1);
      expect(runtime.queries.some((q) => q.text.includes('UPDATE recovery_codes SET used_at'))).toBe(
        false,
      );
    });
  });
});
