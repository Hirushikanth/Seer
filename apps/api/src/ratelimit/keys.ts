import { deriveKeyedHash } from '../common/hmac.js';

// Keyed hashing for rate-limit, sign-in bucket and recovery-attempt tables. Raw usernames and
// network addresses are never stored (docs/planning/03-System-Architecture.md section 7.1;
// docs/planning/07-API-Contract.md section 6): every key is HMAC-SHA-256 under RATE_LIMIT_HMAC_KEY
// with a fixed domain tag. Usernames are NFC-normalized and lower-cased before hashing, matching
// the case-insensitive username comparison rule.
export function normalizeUsernameForRateLimit(username: string): string {
  return username.normalize('NFC').toLowerCase();
}

export function rateLimitAddressHash(hmacKey: string, address: string): Buffer {
  return deriveKeyedHash(hmacKey, 'seer:rate-limit:address:v1', address);
}

export function rateLimitUsernameHash(hmacKey: string, username: string): Buffer {
  return deriveKeyedHash(
    hmacKey,
    'seer:rate-limit:username:v1',
    normalizeUsernameForRateLimit(username),
  );
}

export function rateLimitScopeKeyHash(hmacKey: string, scope: string, subject: string): Buffer {
  return deriveKeyedHash(hmacKey, 'seer:rate-limit:scope-key:v1', scope, subject);
}

// Jitter is derived deterministically from the HMAC key, the bucket key (username hash and
// address hash) and the attempt count, so the same delay decision always produces the same
// jitter without storing randomness and without depending on the clock.
export function signInJitterDigest(
  hmacKey: string,
  usernameHash: Buffer,
  addressHash: Buffer,
  failedLogins: number,
): Buffer {
  return deriveKeyedHash(
    hmacKey,
    'seer:signin-delay-jitter:v1',
    usernameHash.toString('hex'),
    addressHash.toString('hex'),
    String(failedLogins),
  );
}
