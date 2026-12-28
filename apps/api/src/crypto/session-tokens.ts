// Session and trusted-device token generation, hashing and CSRF derivation.
//
// Governing rules:
// - docs/planning/06-Implementation-Plan.md lines 56-57: server-side sessions use a
//   32-byte random token and store its SHA-256 hash only; CSRF token is
//   `HMAC-SHA-256(serverKey, sessionToken)` and `sessions.csrf_token_hash` stores the
//   SHA-256 hash of that derived value; the derived token is returned to the client.
// - docs/planning/07-API-Contract.md section 3 "CSRF token" (line 54): "the token is
//   derived as `HMAC-SHA-256(serverKey, sessionToken)`; `sessions.csrf_token_hash` stores
//   the SHA-256 of that derived value"; section 3 "Session resolution" (line 50): the
//   guard hashes the session cookie token with SHA-256.
// - docs/planning/07-API-Contract.md section 8 SessionView (line 498): `csrfToken` is
//   `HMAC-SHA-256(serverKey, sessionToken), base64url`. Therefore the derived CSRF token
//   is the unpadded base64url string, and hashCsrfToken hashes its UTF-8 bytes.
// - docs/planning/08-Security-and-Testing-Strategy.md line 77: session and device
//   tokens are 32 random bytes from a cryptographic random generator, stored hashed;
//   secret comparisons in application code use constant time, and CSRF derivation uses
//   its own server key (line 78).
// - schema/seer-v0.2.sql sessions (lines 326-331): `token_hash bytea`,
//   `csrf_token_hash bytea`; trusted_devices (lines 311-316): `token_hash bytea`.
//   Hashes are returned as 32-byte Buffers for bytea.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOKEN_BYTES = 32;

// Session cookie token: 32 random bytes, base64url without padding (43 characters).
export function newSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

// Generic trusted-device token (M6 trusted devices): 32 random bytes, base64url.
// Stored as hashToken(deviceToken) in trusted_devices.token_hash, never raw.
export function newDeviceToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

// SHA-256 over the UTF-8 token string, 32-byte Buffer for sessions.token_hash /
// trusted_devices.token_hash bytea columns.
export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

// Derived CSRF token: HMAC-SHA-256(serverKey, sessionToken) rendered as unpadded
// base64url (43 characters). The server re-derives it from the raw session cookie token.
export function deriveCsrfToken(
  serverKey: string | Uint8Array,
  sessionToken: string,
): string {
  return createHmac('sha256', serverKey).update(sessionToken, 'utf8').digest('base64url');
}

// SHA-256 over the UTF-8 bytes of the derived base64url CSRF token, 32-byte Buffer for
// sessions.csrf_token_hash bytea.
export function hashCsrfToken(derivedCsrfToken: string): Buffer {
  return createHash('sha256').update(derivedCsrfToken, 'utf8').digest();
}

// Constant-time comparison for the X-CSRF-Token header against the re-derived token
// (07-API-Contract.md line 52: "compared in constant time").
export function csrfTokensEqual(expected: string, actual: string): boolean {
  const expectedBytes = Buffer.from(expected, 'utf8');
  const actualBytes = Buffer.from(actual, 'utf8');
  if (expectedBytes.length !== actualBytes.length) {
    return false;
  }
  return timingSafeEqual(expectedBytes, actualBytes);
}
