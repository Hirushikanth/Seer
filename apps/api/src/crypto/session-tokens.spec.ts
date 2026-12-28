import { createHash, createHmac } from 'node:crypto';
import {
  TOKEN_BYTES,
  csrfTokensEqual,
  deriveCsrfToken,
  hashCsrfToken,
  hashToken,
  newDeviceToken,
  newSessionToken,
} from './session-tokens.js';

// Obviously fake test-only server keys; never real secrets.
const FAKE_SERVER_KEY = 'unit-test-only-fake-session-server-key-not-a-secret';
const OTHER_FAKE_SERVER_KEY = 'unit-test-only-other-fake-server-key-not-a-secret';

describe('session and device tokens', () => {
  it('creates 32-byte base64url session tokens', () => {
    const token = newSessionToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(token).not.toContain('=');
    expect(token).not.toContain('+');
    expect(token).not.toContain('/');
    expect(Buffer.from(token, 'base64url')).toHaveLength(TOKEN_BYTES);
    expect(Buffer.from(token, 'base64url').toString('base64url')).toBe(token);
  });

  it('creates 1000 unique session tokens', () => {
    const tokens = new Set<string>();
    for (let index = 0; index < 1000; index += 1) {
      const token = newSessionToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      tokens.add(token);
    }
    expect(tokens.size).toBe(1000);
  });

  it('creates 32-byte base64url device tokens with 1000 unique draws', () => {
    const tokens = new Set<string>();
    for (let index = 0; index < 1000; index += 1) {
      const token = newDeviceToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(TOKEN_BYTES);
      tokens.add(token);
    }
    expect(tokens.size).toBe(1000);
  });

  it('hashes tokens with SHA-256 into a 32-byte Buffer for bytea columns', () => {
    const token = newSessionToken();
    const hash = hashToken(token);

    expect(Buffer.isBuffer(hash)).toBe(true);
    expect(hash).toHaveLength(32);
    expect(hash).toEqual(createHash('sha256').update(token, 'utf8').digest());
    expect(hashToken(token)).toEqual(hash);
    expect(hashToken(newDeviceToken())).not.toEqual(hash);
    // SHA-256("abc") known-answer vector.
    expect(hashToken('abc').toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('derives the CSRF token as HMAC-SHA-256(serverKey, sessionToken) base64url', () => {
    const sessionToken = newSessionToken();
    const csrfToken = deriveCsrfToken(FAKE_SERVER_KEY, sessionToken);

    expect(csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(csrfToken).toBe(
      createHmac('sha256', FAKE_SERVER_KEY).update(sessionToken, 'utf8').digest('base64url'),
    );
    expect(deriveCsrfToken(FAKE_SERVER_KEY, sessionToken)).toBe(csrfToken);
    expect(Buffer.from(csrfToken, 'base64url')).toHaveLength(32);

    // RFC 4231 case 2 HMAC-SHA-256 vector, base64url encoded.
    expect(deriveCsrfToken('Jefe', 'what do ya want for nothing?')).toBe(
      Buffer.from(
        '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
        'hex',
      ).toString('base64url'),
    );
  });

  it('is key-dependent and token-dependent for CSRF derivation', () => {
    const [first, second] = [newSessionToken(), newSessionToken()];
    const csrf = deriveCsrfToken(FAKE_SERVER_KEY, first);

    expect(deriveCsrfToken(OTHER_FAKE_SERVER_KEY, first)).not.toBe(csrf);
    expect(deriveCsrfToken(FAKE_SERVER_KEY, second)).not.toBe(csrf);
    expect(deriveCsrfToken(Buffer.from(FAKE_SERVER_KEY, 'utf8'), first)).toBe(csrf);
  });

  it('hashes the derived CSRF token with SHA-256 for sessions.csrf_token_hash', () => {
    const sessionToken = newSessionToken();
    const csrfToken = deriveCsrfToken(FAKE_SERVER_KEY, sessionToken);
    const csrfHash = hashCsrfToken(csrfToken);

    expect(Buffer.isBuffer(csrfHash)).toBe(true);
    expect(csrfHash).toHaveLength(32);
    expect(csrfHash).toEqual(createHash('sha256').update(csrfToken, 'utf8').digest());
    expect(csrfHash).toEqual(hashToken(csrfToken));
    expect(csrfHash).not.toEqual(hashToken(sessionToken));
    expect(hashCsrfToken(csrfToken)).toEqual(csrfHash);
  });

  it('compares CSRF tokens in constant time', () => {
    const csrfToken = deriveCsrfToken(FAKE_SERVER_KEY, newSessionToken());

    expect(csrfTokensEqual(csrfToken, csrfToken)).toBe(true);
    expect(csrfTokensEqual(csrfToken, deriveCsrfToken(FAKE_SERVER_KEY, newSessionToken()))).toBe(
      false,
    );
    expect(csrfTokensEqual(csrfToken, csrfToken.slice(0, -1))).toBe(false);
    expect(csrfTokensEqual(csrfToken, `${csrfToken}x`)).toBe(false);
    expect(csrfTokensEqual('', '')).toBe(true);
  });
});
