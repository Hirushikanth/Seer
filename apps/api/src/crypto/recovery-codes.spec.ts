import { createHmac } from 'node:crypto';
import {
  RECOVERY_CODE_BYTES,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LENGTH,
  encodeBase32,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeCandidate,
  verifyCode,
} from './recovery-codes.js';

// Obviously fake test-only pepper; never a real secret.
const FAKE_PEPPER = 'unit-test-only-fake-recovery-pepper-not-a-secret';
const OTHER_FAKE_PEPPER = 'unit-test-only-other-fake-pepper-not-a-secret';

describe('recovery codes', () => {
  describe('Base32 encoding', () => {
    it('matches RFC 4648 known-answer vectors without padding', () => {
      const vectors: ReadonlyArray<readonly [string, string]> = [
        ['', ''],
        ['f', 'MY'],
        ['fo', 'MZXQ'],
        ['foo', 'MZXW6'],
        ['foob', 'MZXW6YQ'],
        ['fooba', 'MZXW6YTB'],
        ['foobar', 'MZXW6YTBOI'],
      ];
      for (const [input, expected] of vectors) {
        expect(encodeBase32(Buffer.from(input, 'ascii'))).toBe(expected);
      }
    });

    it('encodes 16 bytes to 26 characters with zero padding bits', () => {
      expect(encodeBase32(Buffer.alloc(RECOVERY_CODE_BYTES, 0))).toBe('A'.repeat(26));
      expect(encodeBase32(Buffer.alloc(RECOVERY_CODE_BYTES, 0xff))).toBe(
        `${'7'.repeat(25)}4`,
      );
      expect(encodeBase32(Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]))).toBe(
        `${'A'.repeat(25)}E`,
      );
    });
  });

  describe('generateRecoveryCodes', () => {
    it('generates exactly 10 codes by default, each 26 uppercase Base32 characters', () => {
      const codes = generateRecoveryCodes();

      expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
      expect(RECOVERY_CODE_COUNT).toBe(10);
      expect(RECOVERY_CODE_LENGTH).toBe(26);
      expect(new Set(codes).size).toBe(10);
      for (const code of codes) {
        expect(code).toMatch(/^[A-Z2-7]{26}$/);
        expect(code).toHaveLength(26);
        // 16 bytes = 128 bits -> the last character carries 2 zero pad bits.
        expect('AEIMQUY4').toContain(code.charAt(25));
        expect(normalizeCandidate(code)).toBe(code);
      }
    });

    it('generates fresh unique codes across draws', () => {
      const all = new Set<string>();
      for (let draw = 0; draw < 20; draw += 1) {
        for (const code of generateRecoveryCodes()) {
          all.add(code);
        }
      }
      expect(all.size).toBe(200);
    });

    it('honours an explicit count and rejects invalid counts', () => {
      expect(generateRecoveryCodes(3)).toHaveLength(3);
      expect(generateRecoveryCodes(1)).toHaveLength(1);
      for (const bad of [0, -1, 101, 1.5, Number.NaN]) {
        expect(() => generateRecoveryCodes(bad)).toThrow(RangeError);
      }
    });
  });

  describe('normalizeCandidate', () => {
    it('uppercases valid 26-character case-insensitive Base32', () => {
      const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      expect(upper).toHaveLength(26);
      expect(normalizeCandidate(upper)).toBe(upper);
      expect(normalizeCandidate('abcdefghijklmnopqrstuvwxyz')).toBe(upper);
      expect(normalizeCandidate('mzxw6ytboi234567abcdefghij')).toBe(
        'MZXW6YTBOI234567ABCDEFGHIJ',
      );
    });

    it('rejects malformed candidates without trimming or stripping separators', () => {
      for (const bad of [
        'A'.repeat(25),
        'A'.repeat(27),
        `${'A'.repeat(25)}0`,
        `${'A'.repeat(25)}1`,
        `${'A'.repeat(25)}8`,
        `${'A'.repeat(25)}9`,
        `${'A'.repeat(25)}-`,
        `${'A'.repeat(25)}\n`,
        `${'A'.repeat(25)}\u0000`,
        ` ${'A'.repeat(25)}`,
        `${'A'.repeat(12)}-${'A'.repeat(13)}`,
        `${'A'.repeat(12)} ${'A'.repeat(13)}`,
        'ABCD-EFGH-IJKL-MNOP-QRST-UV',
      ]) {
        expect(normalizeCandidate(bad)).toBeNull();
      }
    });
  });

  describe('hashRecoveryCode and verifyCode', () => {
    it('hashes normalized codes with peppered HMAC-SHA-256 into a 32-byte Buffer', () => {
      const code = generateRecoveryCodes(1)[0]!;
      const hash = hashRecoveryCode(code, FAKE_PEPPER);

      expect(Buffer.isBuffer(hash)).toBe(true);
      expect(hash).toHaveLength(32);
      expect(hash).toEqual(
        createHmac('sha256', FAKE_PEPPER).update(code.toUpperCase(), 'utf8').digest(),
      );
      expect(hashRecoveryCode(code.toLowerCase(), FAKE_PEPPER)).toEqual(hash);
      expect(hashRecoveryCode(code, FAKE_PEPPER)).toEqual(hash);
    });

    it('is key-dependent and code-dependent', () => {
      const [code, otherCode] = generateRecoveryCodes(2) as [string, string];
      const hash = hashRecoveryCode(code, FAKE_PEPPER);

      expect(hashRecoveryCode(code, OTHER_FAKE_PEPPER)).not.toEqual(hash);
      expect(hashRecoveryCode(otherCode, FAKE_PEPPER)).not.toEqual(hash);
    });

    it('throws on malformed codes without echoing the candidate', () => {
      const malformed = 'not-a-valid-recovery-code';
      for (const bad of [malformed, `${'A'.repeat(25)}0`, 'A'.repeat(25)]) {
        let caught: unknown;
        try {
          hashRecoveryCode(bad, FAKE_PEPPER);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(RangeError);
        expect((caught as Error).message).toBe('Invalid recovery code format');
        expect((caught as Error).message).not.toContain(bad);
      }
    });

    it('verifies case-insensitively against the stored hash in constant time', () => {
      const [code, otherCode] = generateRecoveryCodes(2) as [string, string];
      const stored = hashRecoveryCode(code, FAKE_PEPPER);

      expect(verifyCode(code, stored, FAKE_PEPPER)).toBe(true);
      expect(verifyCode(code.toLowerCase(), stored, FAKE_PEPPER)).toBe(true);
      expect(verifyCode(otherCode, stored, FAKE_PEPPER)).toBe(false);
      expect(verifyCode(code, stored, OTHER_FAKE_PEPPER)).toBe(false);
      expect(verifyCode('malformed', stored, FAKE_PEPPER)).toBe(false);
      expect(verifyCode(code, stored.subarray(0, 31), FAKE_PEPPER)).toBe(false);
      expect(verifyCode(code, Buffer.alloc(32, 0), FAKE_PEPPER)).toBe(false);

      const tampered = Buffer.from(stored);
      tampered[0] = (tampered[0] ?? 0) ^ 0xff;
      expect(verifyCode(code, tampered, FAKE_PEPPER)).toBe(false);
    });
  });
});
