import {
  RESERVED_USERNAMES,
  validateUsername,
} from './username-policy.js';

describe('username policy', () => {
  it('accepts valid usernames matching the contract pattern', () => {
    for (const username of ['alice', 'Alice_01', 'a-b', 'abc', 'A_1-9', 'a'.repeat(32), 'Z9_-']) {
      expect(validateUsername(username)).toEqual({ ok: true, normalizedUsername: username });
    }
  });

  it('rejects usernames outside the 3-32 character ASCII pattern', () => {
    for (const username of [
      '',
      'ab',
      'a'.repeat(33),
      '1abc',
      '_abc',
      '-abc',
      'ab c',
      'abc.',
      'abc@example.test',
      'abc\n',
      'abc\r',
      'abc\u2028',
      '\u00e1lice',
      'e\u0301abc',
      'abc\u{1F600}',
      '\uFF41\uFF42\uFF43',
    ]) {
      expect(validateUsername(username)).toMatchObject({
        ok: false,
        field: 'username',
        code: 'USERNAME_INVALID_FORMAT',
      });
    }
  });

  it('normalizes NFC before validating', () => {
    // Decomposed input composes to a non-ASCII letter, which fails the ASCII pattern.
    expect(validateUsername('e\u0301abc')).toMatchObject({
      ok: false,
      code: 'USERNAME_INVALID_FORMAT',
    });
    expect(validateUsername('alice')).toEqual({ ok: true, normalizedUsername: 'alice' });
  });

  it('rejects every reserved word in the schema check, case-insensitively', () => {
    const expectedReserved = [
      'admin',
      'administrator',
      'support',
      'root',
      'system',
      'seer',
      'api',
      'auth',
      'login',
      'signup',
      'recovery',
      'profile',
      'settings',
      'help',
      'security',
      'billing',
    ];
    expect([...RESERVED_USERNAMES].sort()).toEqual([...expectedReserved].sort());

    for (const word of expectedReserved) {
      expect(validateUsername(word)).toMatchObject({
        ok: false,
        field: 'username',
        code: 'USERNAME_RESERVED',
      });
      const capitalized = `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;
      expect(validateUsername(capitalized)).toMatchObject({
        ok: false,
        code: 'USERNAME_RESERVED',
      });
      expect(validateUsername(word.toUpperCase())).toMatchObject({
        ok: false,
        code: 'USERNAME_RESERVED',
      });
    }
  });

  it('allows names that merely contain a reserved word', () => {
    for (const username of ['admin1', 'administrator1', 'seer_user', 'my-support']) {
      expect(validateUsername(username)).toEqual({ ok: true, normalizedUsername: username });
    }
  });
});
