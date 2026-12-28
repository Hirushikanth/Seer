import { createHmac } from 'node:crypto';

// Local keyed hashing primitives. Rate-limit tables and audit rows only ever store keyed
// HMAC-SHA-256 digests, never raw usernames or network addresses
// (docs/planning/03-System-Architecture.md section 7.1; docs/planning/07-API-Contract.md section 6).
// This module intentionally depends only on node:crypto (the shared crypto library is built by a
// separate lane and is not referenced here).
export function hmacSha256(key: string | Buffer, data: string | Buffer): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

// Domain-separated keyed hash over NUL-joined UTF-8 parts. Callers pass fixed literal domain tags
// so hashes for different purposes can never collide even under the same HMAC key.
export function deriveKeyedHash(key: string, domain: string, ...parts: string[]): Buffer {
  return hmacSha256(key, [domain, ...parts].join('\u0000'));
}

export function deriveKeyedHashHex(key: string, domain: string, ...parts: string[]): string {
  return deriveKeyedHash(key, domain, ...parts).toString('hex');
}
