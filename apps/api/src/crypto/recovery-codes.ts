// One-time recovery code generation, normalization and peppered hashing.
//
// Governing rules:
// - docs/planning/01-PRD.md AUTH-3 (line 47): about 10 one-time recovery codes, each
//   16 random bytes shown once as 26 case-insensitive Base32 characters, stored only as
//   a peppered HMAC-SHA-256 hash.
// - docs/planning/06-Implementation-Plan.md line 60: same generation and storage rule.
// - docs/planning/07-API-Contract.md section 8 RecoveryCode type (line 392):
//   `^[A-Za-z2-7]{26}$`, case-insensitive Base32; RecoveryCodes/Results (lines 506, 517,
//   523, 529, 531) say "exactly 10, shown once"; section 7 line 373 requires a
//   26-character case-insensitive Base32 recovery code on recovery entry.
// - schema/seer-v0.2.sql recovery_codes (lines 299-309): `code_hash bytea NOT NULL`,
//   unique per user. A 32-byte HMAC-SHA-256 digest is returned as a Buffer for bytea.
// - docs/planning/08-Security-and-Testing-Strategy.md lines 76-78: secret comparisons use
//   constant time; recovery-code HMAC uses its own key material (RECOVERY_PEPPER).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_BYTES = 16;
export const RECOVERY_CODE_LENGTH = 26;
export const RECOVERY_CODE_PATTERN = /^[A-Za-z2-7]{26}$/;

// RFC 4648 base32 alphabet, uppercase, unpadded. 16 bytes = 128 bits encodes to
// ceil(128 / 5) = 26 characters; the final character carries 3 data bits and 2 zero bits.
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function encodeBase32(bytes: Uint8Array): string {
  let output = '';
  let buffer = 0;
  let bitCount = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      output += BASE32_ALPHABET.charAt((buffer >>> bitCount) & 31);
      buffer &= (1 << bitCount) - 1;
    }
  }
  if (bitCount > 0) {
    output += BASE32_ALPHABET.charAt((buffer << (5 - bitCount)) & 31);
  }
  return output;
}

// Generates `count` recovery codes (default 10 per the Contract's RecoveryCodes DTO).
// Each code is 16 random bytes from the cryptographic random generator, shown once as
// 26 uppercase Base32 characters.
export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new RangeError('Recovery code count must be an integer between 1 and 100');
  }
  const codes: string[] = [];
  for (let index = 0; index < count; index += 1) {
    codes.push(encodeBase32(randomBytes(RECOVERY_CODE_BYTES)));
  }
  return codes;
}

// Contract format: exactly 26 characters of `[A-Za-z2-7]`, case-insensitive Base32.
// Normalization is uppercase only: no trimming, whitespace or hyphen stripping, because
// the DTO pattern rejects anything else (07-API-Contract.md line 392). Returns null when
// the candidate does not match the contract format.
export function normalizeCandidate(candidate: string): string | null {
  if (candidate.length !== RECOVERY_CODE_LENGTH || !RECOVERY_CODE_PATTERN.test(candidate)) {
    return null;
  }
  return candidate.toUpperCase();
}

// Storage hash: HMAC-SHA-256(pepper, normalizedCode), returned as a 32-byte Buffer for
// recovery_codes.code_hash bytea (schema/seer-v0.2.sql line 302). Throws RangeError for
// a malformed code without including the candidate value in the message.
export function hashRecoveryCode(code: string, pepper: string | Uint8Array): Buffer {
  const normalized = normalizeCandidate(code);
  if (normalized === null) {
    throw new RangeError('Invalid recovery code format');
  }
  return createHmac('sha256', pepper).update(normalized, 'utf8').digest();
}

// Constant-time verification against the stored bytea hash. Case-insensitive via
// normalization; malformed candidates or mismatched hash lengths return false.
export function verifyCode(
  candidate: string,
  storedHash: Uint8Array,
  pepper: string | Uint8Array,
): boolean {
  const normalized = normalizeCandidate(candidate);
  if (normalized === null) {
    return false;
  }
  const expected = createHmac('sha256', pepper).update(normalized, 'utf8').digest();
  const stored = Buffer.from(storedHash);
  if (stored.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(stored, expected);
}
