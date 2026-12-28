import { hash as rawArgon2Hash, type Algorithm } from '@node-rs/argon2';
import { Argon2Hasher, HashPermitExceededError } from './argon2.js';
import { ARGON2_DEFAULTS } from '../config/index.js';

// Algorithm.Argon2i = 1 in @node-rs/argon2 (ambient const enum, so use the declared value).
const ARGON2I_ALGORITHM: Algorithm = 1 as Algorithm;

const FAST_PARAMS = {
  memoryKiB: 8192,
  iterations: 1,
  parallelism: 1,
  maxConcurrent: 2,
  permitWaitMs: 1000,
} as const;

// Obviously fake test-only passphrase, never a real credential.
const FAKE_PASSPHRASE = 'seer-test-only fake passphrase';

describe('Argon2Hasher', () => {
  it('uses the configured defaults from the typed config constant', () => {
    const hasher = new Argon2Hasher();

    expect(hasher.memoryKiB).toBe(ARGON2_DEFAULTS.memoryKiB);
    expect(hasher.memoryKiB).toBe(65536);
    expect(hasher.iterations).toBe(3);
    expect(hasher.parallelism).toBe(1);
    expect(hasher.maxConcurrent).toBe(2);
    expect(hasher.permitWaitMs).toBe(100);
    expect(hasher.activeHashCount).toBe(0);
  });

  it('hashes to an Argon2id PHC string and verifies roundtrip', async () => {
    const hasher = new Argon2Hasher(FAST_PARAMS);

    const encoded = await hasher.hash(FAKE_PASSPHRASE);

    expect(encoded).toMatch(/^\$argon2id\$v=19\$m=8192,t=1,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(encoded).not.toContain(FAKE_PASSPHRASE);
    expect(await hasher.verify(encoded, FAKE_PASSPHRASE)).toBe(true);
    expect(await hasher.verify(encoded, 'different fake passphrase')).toBe(false);
    expect(hasher.activeHashCount).toBe(0);
  });

  it('salts each hash independently so the same password hashes differ', async () => {
    const hasher = new Argon2Hasher(FAST_PARAMS);

    const first = await hasher.hash(FAKE_PASSPHRASE);
    const second = await hasher.hash(FAKE_PASSPHRASE);

    expect(first).not.toBe(second);
    expect(await hasher.verify(first, FAKE_PASSPHRASE)).toBe(true);
    expect(await hasher.verify(second, FAKE_PASSPHRASE)).toBe(true);
  });

  it('normalizes NFC on both hash and verify', async () => {
    const hasher = new Argon2Hasher(FAST_PARAMS);
    const composed = 'caf\u00e9-test-only-passphrase';
    const decomposed = 'cafe\u0301-test-only-passphrase';

    const hashOfDecomposed = await hasher.hash(decomposed);
    expect(await hasher.verify(hashOfDecomposed, composed)).toBe(true);
    expect(await hasher.verify(hashOfDecomposed, decomposed)).toBe(true);

    const hashOfComposed = await hasher.hash(composed);
    expect(await hasher.verify(hashOfComposed, decomposed)).toBe(true);
  });

  it('accepts only Argon2id hashes and treats malformed hashes as false', async () => {
    const hasher = new Argon2Hasher(FAST_PARAMS);
    const argon2iHash = await rawArgon2Hash(FAKE_PASSPHRASE, {
      algorithm: ARGON2I_ALGORITHM,
      memoryCost: FAST_PARAMS.memoryKiB,
      timeCost: FAST_PARAMS.iterations,
      parallelism: FAST_PARAMS.parallelism,
    });

    expect(argon2iHash.startsWith('$argon2i$')).toBe(true);
    expect(await hasher.verify(argon2iHash, FAKE_PASSPHRASE)).toBe(false);
    expect(await hasher.verify(`$argon2d$v=19$m=8192,t=1,p=1$fake$fake`, FAKE_PASSPHRASE)).toBe(
      false,
    );
    expect(await hasher.verify('$argon2id$broken', FAKE_PASSPHRASE)).toBe(false);
    expect(await hasher.verify('not-a-phc-string', FAKE_PASSPHRASE)).toBe(false);
    expect(await hasher.verify('', FAKE_PASSPHRASE)).toBe(false);
  });

  it('rejects excess hash requests with HashPermitExceededError and retryAfterSeconds 1', async () => {
    const hasher = new Argon2Hasher({
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
      maxConcurrent: 1,
      permitWaitMs: 0,
    });

    const inFlight = hasher.hash(FAKE_PASSPHRASE);
    expect(hasher.activeHashCount).toBe(1);

    let caught: unknown;
    try {
      await hasher.hash('another fake passphrase for capacity test');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HashPermitExceededError);
    expect((caught as HashPermitExceededError).retryAfterSeconds).toBe(1);
    expect((caught as Error).message).not.toContain(FAKE_PASSPHRASE);

    const encoded = await inFlight;
    expect(await hasher.verify(encoded, FAKE_PASSPHRASE)).toBe(true);
    expect(hasher.activeHashCount).toBe(0);

    const next = await hasher.hash(FAKE_PASSPHRASE);
    expect(await hasher.verify(next, FAKE_PASSPHRASE)).toBe(true);
  });

  it('validates parameters', () => {
    expect(() => new Argon2Hasher({ memoryKiB: 7 })).toThrow(RangeError);
    expect(() => new Argon2Hasher({ iterations: 0 })).toThrow(RangeError);
    expect(() => new Argon2Hasher({ parallelism: 0 })).toThrow(RangeError);
    expect(() => new Argon2Hasher({ maxConcurrent: 0 })).toThrow(RangeError);
    expect(() => new Argon2Hasher({ permitWaitMs: -1 })).toThrow(RangeError);
  });
});
