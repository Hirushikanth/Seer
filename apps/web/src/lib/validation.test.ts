import { describe, expect, it } from 'vitest';
import {
  RECOVERY_CODE_MESSAGE,
  USERNAME_FORMAT_MESSAGE,
  USERNAME_RESERVED_MESSAGE,
  validateDateString,
  validateNewPassword,
  validateRecoveryCode,
  validateSigninPassword,
  validateUsername,
} from './validation';

describe('validateUsername', () => {
  it('accepts valid usernames', () => {
    expect(validateUsername('abc')).toEqual({ ok: true });
    expect(validateUsername('Hirushi_01-a')).toEqual({ ok: true });
    expect(validateUsername('a'.repeat(32))).toEqual({ ok: true });
  });

  it('rejects empty, malformed and reserved usernames', () => {
    expect(validateUsername('')).toMatchObject({ ok: false, code: 'REQUIRED' });
    for (const bad of ['ab', '1abc', '_abc', 'a'.repeat(33), 'has space', 'emoji😀', 'abc\n']) {
      expect(validateUsername(bad)).toMatchObject({
        ok: false,
        code: 'USERNAME_INVALID_FORMAT',
        message: USERNAME_FORMAT_MESSAGE,
      });
    }
    expect(validateUsername('Admin')).toMatchObject({
      ok: false,
      code: 'USERNAME_RESERVED',
      message: USERNAME_RESERVED_MESSAGE,
    });
    expect(validateUsername('seer')).toMatchObject({ ok: false, code: 'USERNAME_RESERVED' });
  });
});

describe('validateNewPassword', () => {
  it('accepts 15-64 code points without the username', () => {
    expect(validateNewPassword('correct horse battery', 'alice')).toEqual({ ok: true });
    expect(validateNewPassword('a'.repeat(64), 'alice')).toEqual({ ok: true });
    expect(validateNewPassword('😀'.repeat(15), 'alice')).toEqual({ ok: true });
  });

  it('rejects short and long passwords counted in Unicode code points', () => {
    expect(validateNewPassword('short', 'alice')).toMatchObject({ ok: false, code: 'PASSWORD_LENGTH' });
    expect(validateNewPassword('😀'.repeat(14), 'alice')).toMatchObject({
      ok: false,
      code: 'PASSWORD_LENGTH',
    });
    expect(validateNewPassword('a'.repeat(65), 'alice')).toMatchObject({
      ok: false,
      code: 'PASSWORD_LENGTH',
    });
  });

  it('rejects a password containing the username case-insensitively', () => {
    expect(validateNewPassword('my ALICE secret passphrase', 'alice')).toMatchObject({
      ok: false,
      code: 'PASSWORD_CONTAINS_USERNAME',
    });
  });
});

describe('validateSigninPassword', () => {
  it('only requires a non-empty candidate up to 256 characters', () => {
    expect(validateSigninPassword('')).toMatchObject({ ok: false, code: 'REQUIRED' });
    expect(validateSigninPassword('short')).toEqual({ ok: true });
    expect(validateSigninPassword('a'.repeat(256))).toEqual({ ok: true });
    expect(validateSigninPassword('a'.repeat(257))).toMatchObject({ ok: false });
  });
});

describe('validateRecoveryCode', () => {
  it('accepts 26 base32 characters case-insensitively', () => {
    expect(validateRecoveryCode('ABCDEFGHIJKLMNOPQRSTUVWXY2')).toEqual({ ok: true });
    expect(validateRecoveryCode('abcdefghijklmnopqrstuvwxy7')).toEqual({ ok: true });
  });

  it('rejects wrong length or characters', () => {
    expect(validateRecoveryCode('')).toMatchObject({ ok: false, code: 'REQUIRED' });
    expect(validateRecoveryCode('ABC')).toMatchObject({
      ok: false,
      code: 'INVALID_FORMAT',
      message: RECOVERY_CODE_MESSAGE,
    });
    expect(validateRecoveryCode('ABCDEFGHIJKLMNOPQRSTUVWXY1')).toMatchObject({ ok: false });
    expect(validateRecoveryCode('ABCDEFGHIJKLMNOPQRSTUVWXY8')).toMatchObject({ ok: false });
    expect(validateRecoveryCode('ABCDEFGHIJKLMNOPQRSTUVWXY0')).toMatchObject({ ok: false });
    expect(validateRecoveryCode('ABCDEFGHIJKLMNOPQRSTUVWXY')).toMatchObject({ ok: false });
    expect(validateRecoveryCode(' ABCDEFGHIJKLMNOPQRSTUVWXY')).toMatchObject({ ok: false });
  });
});

describe('validateDateString', () => {
  it('accepts valid YYYY-MM-DD dates within bounds', () => {
    expect(validateDateString('2026-02-28')).toEqual({ ok: true });
    expect(validateDateString('2026-01-01', { minDate: '2026-01-01', maxDate: '2026-12-31' })).toEqual(
      { ok: true },
    );
  });

  it('rejects wrong shapes, impossible dates and out-of-range dates', () => {
    expect(validateDateString('')).toMatchObject({ ok: false, code: 'REQUIRED' });
    expect(validateDateString('28/02/2026')).toMatchObject({ ok: false, code: 'INVALID_FORMAT' });
    expect(validateDateString('2026-2-28')).toMatchObject({ ok: false, code: 'INVALID_FORMAT' });
    expect(validateDateString('2025-02-29')).toMatchObject({ ok: false, code: 'INVALID_DATE' });
    expect(validateDateString('1999-12-31', { minDate: '2000-01-01' })).toMatchObject({
      ok: false,
      code: 'TOO_EARLY',
      message: 'Date must be on or after 2000-01-01.',
    });
    expect(validateDateString('2027-01-01', { maxDate: '2026-12-31' })).toMatchObject({
      ok: false,
      code: 'TOO_LATE',
      message: 'Date must be on or before 2026-12-31.',
    });
    expect(
      validateDateString('2027-01-01', { minDate: '2000-01-01', maxDate: '2026-12-31' }),
    ).toMatchObject({
      ok: false,
      message: 'Date must be between 2000-01-01 and 2026-12-31.',
    });
  });
});
