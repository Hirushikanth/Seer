// Keyed HMAC-SHA-256 helpers for rate-limit, bucket and detection hashes.
//
// Governing rules:
// - docs/planning/07-API-Contract.md section 6 (line 192): rate-limit keys are
//   "HMAC-SHA-256 values, never raw usernames or addresses". Line 208: sign-in attempt
//   buckets, recovery_code_attempts and auth_rate_limits store keyed username/address
//   hashes. Schema columns are `username_hash bytea`, `address_hash bytea` and
//   `key_hash bytea` (schema/seer-v0.2.sql lines 38-43, 376-386); callers that persist
//   those can decode this hex string to bytes or use hmacSha256 directly.
// - docs/planning/01-PRD.md AUTH-2 (line 46): delay state is keyed by username hash plus
//   network-address hash so timing and 429 behaviour do not reveal existence.
// - docs/planning/08-Security-and-Testing-Strategy.md line 78: rate-limit HMAC uses its
//   own key material (RATE_LIMIT_HMAC_KEY), separate from recovery and CSRF keys.

import { createHmac } from 'node:crypto';

// Raw HMAC-SHA-256 digest as a 32-byte Buffer.
export function hmacSha256(
  key: string | Uint8Array,
  message: string | Uint8Array,
): Buffer {
  return createHmac('sha256', key).update(message).digest();
}

// Lowercase hexadecimal HMAC-SHA-256 (64 characters).
export function hmacSha256Hex(
  key: string | Uint8Array,
  message: string | Uint8Array,
): string {
  return createHmac('sha256', key).update(message).digest('hex');
}

// Rate-limit/bucket key hash: lowercase hex HMAC-SHA-256 keyed by the configured
// rate-limit HMAC key. Value is the raw username or address being keyed; callers must
// never store or log the raw value alongside this keyed hash.
export function hmacWithRateLimitKey(
  value: string,
  rateLimitKey: string | Uint8Array,
): string {
  return hmacSha256Hex(rateLimitKey, value);
}
