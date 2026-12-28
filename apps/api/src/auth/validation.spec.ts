import { SeerError } from '../common/errors/index.js';
import {
  assertNewPassword,
  isValidTimeZone,
  parsePasswordChangeBody,
  parsePasswordConfirmBody,
  parseRecoveryBody,
  parseSigninBody,
  parseSignupBody,
  type ParsedSignup,
} from './validation.js';

const LEGAL = { termsVersion: 'terms-1', privacyNoticeVersion: 'privacy-1' };
const STRONG = 'quiet river lantern meadow 4821';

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

function expectValidationError(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    const seer = error as SeerError;
    expect(seer.status).toBe(422);
    expect(seer.code).toBe('VALIDATION_FAILED');
    return seer;
  }
  throw new Error('expected validation error');
}

describe('identity request validation', () => {
  describe('parseSignupBody', () => {
    it('accepts a valid signup and applies defaults', () => {
      const parsed = parseSignupBody(signupBody(), LEGAL);
      expect(parsed).toEqual<Partial<ParsedSignup>>({
        username: 'Alice_1',
        password: STRONG,
        reportingCurrency: undefined,
        timeZone: 'UTC',
      });
    });

    it('rejects unknown fields with 422 VALIDATION_FAILED', () => {
      const error = expectValidationError(() =>
        parseSignupBody(signupBody({ email: 'a@example.test' }), LEGAL),
      );
      expect(error.fields).toEqual([
        { path: 'email', code: 'UNKNOWN_FIELD', message: 'Unknown field.' },
      ]);
    });

    it('rejects a missing or false 18+ affirmation', () => {
      for (const value of [undefined, false, 'true']) {
        const body = signupBody();
        if (value === undefined) delete body['adultConfirmed'];
        else body['adultConfirmed'] = value;
        const error = expectValidationError(() => parseSignupBody(body, LEGAL));
        expect(error.fields?.[0]?.path).toBe('adultConfirmed');
      }
    });

    it('rejects invalid and reserved usernames', () => {
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ username: 'ab' }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'username', code: 'USERNAME_INVALID_FORMAT' });
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ username: 'Admin' }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'username', code: 'USERNAME_RESERVED' });
    });

    it('applies D1 password rules on the password field without echoing the value', () => {
      const short = 'too short';
      const shortError = expectValidationError(() =>
        parseSignupBody(signupBody({ password: short }), LEGAL),
      );
      expect(shortError.fields?.[0]).toMatchObject({
        path: 'password',
        code: 'PASSWORD_TOO_SHORT',
      });
      expect(JSON.stringify(shortError.fields)).not.toContain(short);

      const containsUsername = 'my Alice_1 secret passphrase';
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ password: containsUsername }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'password', code: 'PASSWORD_CONTAINS_USERNAME' });

      const common = 'passwordpassword';
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ password: common }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'password', code: 'PASSWORD_TOO_COMMON' });

      const long = 'a'.repeat(65);
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ password: long }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'password', code: 'PASSWORD_TOO_LONG' });
    });

    it('requires current terms and privacy notice versions', () => {
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ termsVersion: 'old' }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'termsVersion', code: 'VERSION_MISMATCH' });
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ privacyNoticeVersion: 'x'.repeat(33) }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'privacyNoticeVersion', code: 'INVALID_FORMAT' });
    });

    it('validates optional currency shape and IANA time zone', () => {
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ reportingCurrency: 'US' }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'reportingCurrency', code: 'UNSUPPORTED_CURRENCY' });
      expect(
        expectValidationError(() =>
          parseSignupBody(signupBody({ timeZone: '+05:30' }), LEGAL),
        ).fields?.[0],
      ).toMatchObject({ path: 'timeZone', code: 'INVALID_TIME_ZONE' });
      expect(
        parseSignupBody(signupBody({ timeZone: 'Asia/Colombo', reportingCurrency: 'USD' }), LEGAL),
      ).toMatchObject({ timeZone: 'Asia/Colombo', reportingCurrency: 'USD' });
    });

    it('rejects non-object bodies', () => {
      expect(expectValidationError(() => parseSignupBody([], LEGAL)).fields?.[0]?.path).toBe(
        'body',
      );
    });
  });

  describe('parseSigninBody', () => {
    it('accepts a short candidate password (D1 does not apply to sign-in)', () => {
      expect(parseSigninBody({ username: 'alice_1', password: 'short' })).toEqual({
        username: 'alice_1',
        password: 'short',
      });
    });

    it('rejects unknown fields, reserved usernames and out-of-range candidates', () => {
      expect(
        expectValidationError(() =>
          parseSigninBody({ username: 'alice_1', password: 'x', extra: 1 }),
        ).fields?.[0],
      ).toMatchObject({ path: 'extra', code: 'UNKNOWN_FIELD' });
      expect(
        expectValidationError(() =>
          parseSigninBody({ username: 'security', password: 'x' }),
        ).fields?.[0],
      ).toMatchObject({ path: 'username', code: 'USERNAME_RESERVED' });
      expect(
        expectValidationError(() =>
          parseSigninBody({ username: 'alice_1', password: '' }),
        ).fields?.[0],
      ).toMatchObject({ path: 'password', code: 'INVALID_FORMAT' });
      expect(
        expectValidationError(() =>
          parseSigninBody({ username: 'alice_1', password: 'x'.repeat(257) }),
        ).fields?.[0],
      ).toMatchObject({ path: 'password', code: 'INVALID_FORMAT' });
    });
  });

  describe('parseRecoveryBody', () => {
    it('accepts a lowercase 26-character Base32 code and defers D1 newPassword checks', () => {
      const parsed = parseRecoveryBody({
        username: 'alice_1',
        recoveryCode: 'abcdefghijklmnopqrstuvwxyz',
        newPassword: 'short',
      });
      expect(parsed.recoveryCode).toBe('abcdefghijklmnopqrstuvwxyz');
      expect(parsed.newPassword).toBe('short');
    });

    it('rejects malformed recovery codes and unknown fields', () => {
      expect(
        expectValidationError(() =>
          parseRecoveryBody({
            username: 'alice_1',
            recoveryCode: 'ABC',
            newPassword: STRONG,
          }),
        ).fields?.[0],
      ).toMatchObject({ path: 'recoveryCode', code: 'INVALID_FORMAT' });
      expect(
        expectValidationError(() =>
          parseRecoveryBody({
            username: 'alice_1',
            recoveryCode: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
            newPassword: STRONG,
            extra: true,
          }),
        ).fields?.[0],
      ).toMatchObject({ path: 'extra', code: 'UNKNOWN_FIELD' });
    });
  });

  describe('password confirm and change', () => {
    it('validates PasswordConfirm shape', () => {
      expect(parsePasswordConfirmBody({ password: 'current password' })).toEqual({
        password: 'current password',
      });
      expect(
        expectValidationError(() => parsePasswordConfirmBody({ password: '' })).fields?.[0],
      ).toMatchObject({ path: 'password', code: 'INVALID_FORMAT' });
      expect(
        expectValidationError(() =>
          parsePasswordConfirmBody({ password: 'x', totp: '123456' }),
        ).fields?.[0],
      ).toMatchObject({ path: 'totp', code: 'UNKNOWN_FIELD' });
    });

    it('validates PasswordChange shape and D1 newPassword field', () => {
      expect(
        parsePasswordChangeBody({ currentPassword: 'old', newPassword: STRONG }),
      ).toEqual({ currentPassword: 'old', newPassword: STRONG });
      expect(
        expectValidationError(() =>
          parsePasswordChangeBody({ currentPassword: 'old' }),
        ).fields?.[0],
      ).toMatchObject({ path: 'newPassword', code: 'REQUIRED' });

      expect(() => assertNewPassword('x', 'Alice_1', 'newPassword')).toThrow(SeerError);
      try {
        assertNewPassword('contains-alice_1-somewhere', 'Alice_1', 'newPassword');
      } catch (caught) {
        const seer = caught as SeerError;
        expect(seer.status).toBe(422);
        expect(seer.code).toBe('VALIDATION_FAILED');
        expect(seer.fields?.[0]).toMatchObject({
          path: 'newPassword',
          code: 'PASSWORD_CONTAINS_USERNAME',
        });
        expect(JSON.stringify(seer.fields)).not.toContain('alice_1-somewhere');
      }
      expect(assertNewPassword(STRONG, 'alice_1', 'newPassword')).toBe(STRONG);
    });
  });

  it('validates IANA time zones', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Asia/Colombo')).toBe(true);
    expect(isValidTimeZone('+05:30')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(' UTC')).toBe(false);
    expect(isValidTimeZone('Not/A_Zone')).toBe(false);
    expect(isValidTimeZone('x'.repeat(65))).toBe(false);
  });
});
