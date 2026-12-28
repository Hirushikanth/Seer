import { createHash } from 'node:crypto';
import { hmacSha256, hmacSha256Hex, hmacWithRateLimitKey } from './keyed-hash.js';

// Obviously fake test-only rate-limit keys; never real secrets.
const FAKE_RATE_LIMIT_KEY = 'unit-test-only-fake-rate-limit-hmac-key';
const OTHER_FAKE_RATE_LIMIT_KEY = 'unit-test-only-other-fake-rate-limit-hmac-key';

describe('keyed hashes', () => {
  it('matches RFC 4231 HMAC-SHA-256 known-answer vectors', () => {
    expect(hmacSha256Hex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
    expect(hmacSha256Hex(Buffer.alloc(20, 0x0b), 'Hi There')).toBe(
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    );
    expect(
      hmacSha256(Buffer.alloc(20, 0x0b), 'Hi There').toString('hex'),
    ).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  });

  it('returns lowercase hex HMAC-SHA-256 from hmacWithRateLimitKey', () => {
    const keyed = hmacWithRateLimitKey('alice@example.test', FAKE_RATE_LIMIT_KEY);

    expect(keyed).toMatch(/^[0-9a-f]{64}$/);
    expect(keyed).toBe(hmacSha256Hex(FAKE_RATE_LIMIT_KEY, 'alice@example.test'));
    expect(hmacWithRateLimitKey('alice@example.test', FAKE_RATE_LIMIT_KEY)).toBe(keyed);
  });

  it('is deterministic, key-dependent and value-dependent', () => {
    const first = hmacWithRateLimitKey('198.51.100.7', FAKE_RATE_LIMIT_KEY);
    const second = hmacWithRateLimitKey('198.51.100.7', OTHER_FAKE_RATE_LIMIT_KEY);
    const third = hmacWithRateLimitKey('198.51.100.8', FAKE_RATE_LIMIT_KEY);

    expect(first).toBe(hmacWithRateLimitKey('198.51.100.7', FAKE_RATE_LIMIT_KEY));
    expect(first).not.toBe(second);
    expect(first).not.toBe(third);
  });

  it('never exposes the raw value or an unkeyed hash', () => {
    const value = 'alice@example.test';
    const keyed = hmacWithRateLimitKey(value, FAKE_RATE_LIMIT_KEY);
    const unkeyed = createHash('sha256').update(value, 'utf8').digest('hex');

    expect(keyed).not.toContain(value);
    expect(keyed).not.toBe(unkeyed);
    expect(hmacWithRateLimitKey('jos\u00e9', FAKE_RATE_LIMIT_KEY)).toMatch(/^[0-9a-f]{64}$/);
  });
});
