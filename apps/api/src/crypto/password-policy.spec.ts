import {
  COMMON_PASSWORDS,
  PASSWORD_MAX_CODE_POINTS,
  PASSWORD_MIN_CODE_POINTS,
  countCodePoints,
  isCommonPassword,
  validateCandidateFormat,
  validateNewPassword,
} from './password-policy.js';

// Obviously fake test fixtures; none of these are real credentials.
const FAKE_USERNAME = 'alice';
const FAKE_PASSPHRASE = 'correct horse battery staple';

describe('password policy', () => {
  describe('length and code-point counting', () => {
    it('accepts 15 and 64 Unicode code points and rejects 14 and 65', () => {
      expect(validateNewPassword('a'.repeat(14), '').ok).toBe(false);
      expect(validateNewPassword('a'.repeat(15), '').ok).toBe(true);
      expect(validateNewPassword('a'.repeat(64), '').ok).toBe(true);
      expect(validateNewPassword('a'.repeat(65), '')).toMatchObject({
        ok: false,
        field: 'password',
        code: 'PASSWORD_TOO_LONG',
      });
    });

    it('counts code points, not UTF-16 units: 15 units but 14 code points fails', () => {
      const fifteenUnitsFourteenCodePoints = 'abcdefghijklm\u{1F600}';
      expect(fifteenUnitsFourteenCodePoints.length).toBe(15);
      expect(countCodePoints(fifteenUnitsFourteenCodePoints)).toBe(14);

      expect(validateNewPassword(fifteenUnitsFourteenCodePoints, '')).toMatchObject({
        ok: false,
        code: 'PASSWORD_TOO_SHORT',
      });
      expect(validateCandidateFormat(fifteenUnitsFourteenCodePoints)).toBe(false);

      const fifteenCodePoints = `${fifteenUnitsFourteenCodePoints}n`;
      expect(countCodePoints(fifteenCodePoints)).toBe(15);
      expect(validateNewPassword(fifteenCodePoints, '').ok).toBe(true);
    });

    it('counts emoji and astral pairs as one code point each', () => {
      expect(countCodePoints('\u{1F600}')).toBe(1);
      expect(countCodePoints('\u{1F600}'.repeat(15))).toBe(15);
      expect(countCodePoints('\u{20BB7}'.repeat(15))).toBe(15);
      expect('\u{20BB7}'.repeat(15).length).toBe(30);

      expect(validateNewPassword('\u{1F600}'.repeat(14), '').ok).toBe(false);
      expect(validateNewPassword('\u{1F600}'.repeat(15), '').ok).toBe(true);
      expect(validateNewPassword('\u{1F600}'.repeat(64), '').ok).toBe(true);
      expect(validateNewPassword('\u{1F600}'.repeat(65), '')).toMatchObject({
        ok: false,
        code: 'PASSWORD_TOO_LONG',
      });
      expect(validateNewPassword('\u{20BB7}'.repeat(14), '').ok).toBe(false);
      expect(validateNewPassword('\u{20BB7}'.repeat(15), '').ok).toBe(true);
    });

    it('counts CJK characters as one code point each', () => {
      const fourteenCjk = '\u5BC6\u78BC'.repeat(7);
      expect(countCodePoints(fourteenCjk)).toBe(14);
      expect(validateNewPassword(fourteenCjk, '').ok).toBe(false);
      expect(validateNewPassword(`${fourteenCjk}\u78BC`, '').ok).toBe(true);
    });

    it('normalizes NFC before counting length', () => {
      const fifteenDecomposed = 'e\u0301'.repeat(15);
      expect(fifteenDecomposed.length).toBe(30);
      const result = validateNewPassword(fifteenDecomposed, '');

      expect(result).toEqual({
        ok: true,
        normalizedPassword: '\u00e9'.repeat(15),
      });
      if (result.ok) {
        expect(countCodePoints(result.normalizedPassword)).toBe(15);
        expect(result.normalizedPassword.normalize('NFC')).toBe(result.normalizedPassword);
      }

      const fourteenDecomposed = 'e\u0301'.repeat(14);
      expect(countCodePoints(fourteenDecomposed.normalize('NFC'))).toBe(14);
      expect(validateNewPassword(fourteenDecomposed, '')).toMatchObject({
        ok: false,
        code: 'PASSWORD_TOO_SHORT',
      });
      expect(countCodePoints(fourteenDecomposed)).toBe(28);
    });

    it('allows spaces and passphrases, preserves them, and never trims or truncates', () => {
      expect(validateNewPassword(FAKE_PASSPHRASE, '')).toEqual({
        ok: true,
        normalizedPassword: FAKE_PASSPHRASE,
      });
      expect(validateNewPassword(' '.repeat(15), '').ok).toBe(true);

      const padded = `  ${'a'.repeat(13)}  `;
      expect(countCodePoints(padded)).toBe(17);
      expect(validateNewPassword(padded, '')).toEqual({
        ok: true,
        normalizedPassword: padded,
      });

      const leadingSpace = ` ${'a'.repeat(14)}`;
      expect(countCodePoints(leadingSpace)).toBe(15);
      expect(validateNewPassword(leadingSpace, '')).toEqual({
        ok: true,
        normalizedPassword: leadingSpace,
      });

      const overlong = 'b'.repeat(65);
      const result = validateNewPassword(overlong, '');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('PASSWORD_TOO_LONG');
        expect(result.message).not.toContain('b'.repeat(65));
      }
    });
  });

  describe('username containment', () => {
    it('rejects a password containing the username case-insensitively', () => {
      expect(
        validateNewPassword(`xx${FAKE_USERNAME}${'x'.repeat(12)}`, FAKE_USERNAME),
      ).toMatchObject({
        ok: false,
        field: 'password',
        code: 'PASSWORD_CONTAINS_USERNAME',
      });
      expect(
        validateNewPassword(`xx${FAKE_USERNAME.toUpperCase()}${'x'.repeat(12)}`, FAKE_USERNAME),
      ).toMatchObject({ ok: false, code: 'PASSWORD_CONTAINS_USERNAME' });
      expect(
        validateNewPassword(`xx${FAKE_USERNAME}${'x'.repeat(12)}`, FAKE_USERNAME.toUpperCase()),
      ).toMatchObject({ ok: false, code: 'PASSWORD_CONTAINS_USERNAME' });
    });

    it('is NFC-aware for the username and the password', () => {
      const composed = 'jos\u00e9';
      const decomposed = 'jose\u0301';
      const passwordWithComposed = `xx${composed}${'x'.repeat(12)}`;

      expect(
        validateNewPassword(passwordWithComposed, decomposed),
      ).toMatchObject({ ok: false, code: 'PASSWORD_CONTAINS_USERNAME' });
      expect(
        validateNewPassword(`xx${decomposed}${'x'.repeat(12)}`, composed),
      ).toMatchObject({ ok: false, code: 'PASSWORD_CONTAINS_USERNAME' });
    });

    it('skips the username check when the username is empty', () => {
      expect(validateNewPassword('x'.repeat(15), '').ok).toBe(true);
      // Exact common-password match is still rejected by the common-list check.
      expect(validateNewPassword('passwordpassword', '')).toMatchObject({
        ok: false,
        code: 'PASSWORD_TOO_COMMON',
      });
    });

    it('produces structured generic failures without echoing the password', () => {
      const forbidden = `secret-${FAKE_USERNAME}-value`;
      const result = validateNewPassword(forbidden, FAKE_USERNAME, 'newPassword');

      expect(result).toMatchObject({
        ok: false,
        field: 'newPassword',
        code: 'PASSWORD_CONTAINS_USERNAME',
      });
      if (!result.ok) {
        expect(result.message).toBe('Password must not contain the username');
      }
      expect(JSON.stringify(result)).not.toContain(forbidden);
      expect(JSON.stringify(result)).not.toContain(FAKE_USERNAME);
    });
  });

  describe('built-in common password list', () => {
    it('is a small, deduplicated, normalized built-in list of about 60 entries', () => {
      expect(COMMON_PASSWORDS.length).toBeGreaterThanOrEqual(50);
      expect(COMMON_PASSWORDS.length).toBeLessThanOrEqual(80);
      expect(new Set(COMMON_PASSWORDS).size).toBe(COMMON_PASSWORDS.length);
      for (const entry of COMMON_PASSWORDS) {
        expect(entry).toBe(entry.toLowerCase());
        expect(entry).toBe(entry.normalize('NFC'));
      }
      for (const example of [
        'passwordpassword',
        '123456789012345',
        'qwertyuiopasdfg',
        'iloveyouiloveyou',
      ]) {
        expect(COMMON_PASSWORDS).toContain(example);
      }
    });

    it('rejects exact common passwords and their case variants', () => {
      for (const entry of [
        'passwordpassword',
        '123456789012345',
        'qwertyuiopasdfg',
        'iloveyouiloveyou',
      ]) {
        expect(validateNewPassword(entry, '')).toMatchObject({
          ok: false,
          field: 'password',
          code: 'PASSWORD_TOO_COMMON',
        });
        expect(isCommonPassword(entry)).toBe(true);
        expect(validateNewPassword(entry.toUpperCase(), '')).toMatchObject({
          ok: false,
          code: 'PASSWORD_TOO_COMMON',
        });
        const mixed = `${entry.slice(0, 1).toUpperCase()}${entry.slice(1)}`;
        expect(validateNewPassword(mixed, '')).toMatchObject({
          ok: false,
          code: 'PASSWORD_TOO_COMMON',
        });
        expect(isCommonPassword(mixed)).toBe(true);
      }
    });

    it('matches only the whole password, never substrings', () => {
      for (const candidate of [
        'xpasswordpasswordx',
        'prefix-123456789012345',
        'qwertyuiopasdfg-suffix',
        'my-iloveyouiloveyou',
      ]) {
        expect(candidate.length).toBeGreaterThanOrEqual(15);
        expect(isCommonPassword(candidate)).toBe(false);
        expect(validateNewPassword(candidate, '')).toEqual({
          ok: true,
          normalizedPassword: candidate,
        });
      }
    });

    it('checks length and username before the common list', () => {
      expect(validateNewPassword('password', '')).toMatchObject({
        ok: false,
        code: 'PASSWORD_TOO_SHORT',
      });
      expect(validateNewPassword('PasswordPassword', FAKE_USERNAME.toUpperCase())).toMatchObject({
        ok: false,
        code: 'PASSWORD_TOO_COMMON',
      });
      expect(validateNewPassword('xxalicexxpasswordpassword', FAKE_USERNAME)).toMatchObject({
        ok: false,
        code: 'PASSWORD_CONTAINS_USERNAME',
      });
    });
  });

  describe('validateCandidateFormat (sign-in fast-fail)', () => {
    it('checks only NFC and 15-64 code points', () => {
      const commonLong = 'passwordpassword';
      expect(validateCandidateFormat(commonLong)).toBe(true);
      expect(validateCandidateFormat('a'.repeat(PASSWORD_MIN_CODE_POINTS))).toBe(true);
      expect(validateCandidateFormat('a'.repeat(PASSWORD_MAX_CODE_POINTS))).toBe(true);
      expect(validateCandidateFormat(`alice${'a'.repeat(10)}`)).toBe(true);
      expect(validateCandidateFormat('a'.repeat(PASSWORD_MIN_CODE_POINTS - 1))).toBe(false);
      expect(validateCandidateFormat('a'.repeat(PASSWORD_MAX_CODE_POINTS + 1))).toBe(false);
      expect(validateCandidateFormat('')).toBe(false);
    });

    it('applies NFC before checking the length window', () => {
      expect(validateCandidateFormat('e\u0301'.repeat(15))).toBe(true);
      expect(validateCandidateFormat('e\u0301'.repeat(14))).toBe(false);
    });
  });
});
