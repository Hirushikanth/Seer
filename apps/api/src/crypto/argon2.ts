// Argon2id password hashing with a per-instance concurrency cap.
//
// Governing rules:
// - docs/planning/01-PRD.md AUTH-2 (line 46): Argon2id v1.3, 64 MiB, 3 iterations,
//   parallelism 1 as the initial benchmark point; cap concurrent hashes (initially 2)
//   and return 429 with Retry-After instead of exhausting memory.
// - docs/planning/06-Implementation-Plan.md line 53 and docs/planning/07-API-Contract.md
//   section 6 line 198: "2 concurrent Argon2id hashes per instance; 100 ms permit wait",
//   "429 with Retry-After: 1".
// - docs/planning/01-PRD.md AUTH-1 (line 45) and 06-Implementation-Plan.md line 52:
//   password hashing uses NFC, applied before length checks; the hasher normalizes on
//   both hash and verify so equivalent NFC/NFD inputs map to the same credential.
// - docs/planning/08-Security-and-Testing-Strategy.md line 76: passwords are never logged
//   or echoed; this module never includes the password in errors or return values.

import {
  hash as argon2Hash,
  verify as argon2Verify,
  type Algorithm,
  type Version,
} from '@node-rs/argon2';
import { ARGON2_DEFAULTS, type Argon2Config } from '../config/index.js';
import { Semaphore } from './semaphore.js';

export { HashPermitExceededError, Semaphore } from './semaphore.js';
export type { PermitRelease } from './semaphore.js';

export const ARGON2ID_HASH_PREFIX = '$argon2id$';
const ARGON2_OUTPUT_LENGTH_BYTES = 32;
// @node-rs/argon2 declares Algorithm and Version as ambient const enums, which cannot
// be referenced as values with isolatedModules enabled. These are the declared values
// in node_modules/@node-rs/argon2/index.d.ts: Algorithm.Argon2id = 2, Version.V0x13 = 1.
// Argon2id only, version 1.3 (PRD AUTH-2, docs/planning/01-PRD.md line 46).
const ARGON2ID_ALGORITHM: Algorithm = 2 as Algorithm;
const ARGON2_VERSION_V0X13: Version = 1 as Version;

export type Argon2HasherOptions = Partial<Argon2Config>;

export class Argon2Hasher {
  readonly memoryKiB: number;
  readonly iterations: number;
  readonly parallelism: number;
  readonly maxConcurrent: number;
  readonly permitWaitMs: number;
  private readonly semaphore: Semaphore;

  constructor(options: Argon2HasherOptions = {}) {
    this.memoryKiB = options.memoryKiB ?? ARGON2_DEFAULTS.memoryKiB;
    this.iterations = options.iterations ?? ARGON2_DEFAULTS.iterations;
    this.parallelism = options.parallelism ?? ARGON2_DEFAULTS.parallelism;
    this.maxConcurrent = options.maxConcurrent ?? ARGON2_DEFAULTS.maxConcurrent;
    this.permitWaitMs = options.permitWaitMs ?? ARGON2_DEFAULTS.permitWaitMs;

    requireIntegerAtLeast('memoryKiB', this.memoryKiB, 8);
    requireIntegerAtLeast('iterations', this.iterations, 1);
    requireIntegerAtLeast('parallelism', this.parallelism, 1);
    requireIntegerAtLeast('maxConcurrent', this.maxConcurrent, 1);
    if (!Number.isFinite(this.permitWaitMs) || this.permitWaitMs < 0) {
      throw new RangeError('permitWaitMs must be a non-negative finite number');
    }

    this.semaphore = new Semaphore(this.maxConcurrent);
  }

  get activeHashCount(): number {
    return this.semaphore.activeCount;
  }

  get waitingHashCount(): number {
    return this.semaphore.waitingCount;
  }

  // Returns a PHC-format Argon2id string ($argon2id$v=19$m=...,t=...,p=...$salt$hash).
  // Throws HashPermitExceededError when no permit becomes available within permitWaitMs.
  async hash(password: string): Promise<string> {
    const normalized = password.normalize('NFC');
    return this.withPermit(() =>
      argon2Hash(normalized, {
        algorithm: ARGON2ID_ALGORITHM,
        version: ARGON2_VERSION_V0X13,
        memoryCost: this.memoryKiB,
        timeCost: this.iterations,
        parallelism: this.parallelism,
        outputLen: ARGON2_OUTPUT_LENGTH_BYTES,
      }),
    );
  }

  // Only Argon2id PHC strings are accepted; malformed or other-algorithm hashes return
  // false rather than throwing. Wrong passwords also return false.
  async verify(encodedHash: string, password: string): Promise<boolean> {
    if (!encodedHash.startsWith(ARGON2ID_HASH_PREFIX)) {
      return false;
    }
    const normalized = password.normalize('NFC');
    return this.withPermit(async () => {
      try {
        return await argon2Verify(encodedHash, normalized);
      } catch {
        return false;
      }
    });
  }

  private withPermit<T>(task: () => Promise<T>): Promise<T> {
    return this.semaphore.run(task, this.permitWaitMs);
  }
}

function requireIntegerAtLeast(name: string, value: number, minimum: number): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be an integer of at least ${minimum}`);
  }
}
