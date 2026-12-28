// Erasure journal store (architecture section 8.1-8.2; owner-approved M6 gate decision 1).
//
// Production hosting uses an Object Lock (WORM) bucket with a 35-day retention; this milestone
// ships the JournalStore interface and a filesystem implementation with identical conditional-create
// semantics. The journal payload contains ONLY the opaque user id, the journal version and the
// erasure time — never PII, ledger data or secrets.
//
// Semantics:
//   - deterministic key: erasure/<userId>.json
//   - payload: {userId, erasedAt, version}
//   - put() is an idempotent conditional create: the first writer creates the object; a retry that
//     presents the same version is accepted and returns the existing receipt (created: false);
//     a different version for an existing key is a conflict and is rejected
//   - get() reads the object back for reconciliation
//
// The filesystem implementation reproduces conditional create with an exclusive open ('wx') and
// fsyncs the file before returning the receipt.

import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';

export const JOURNAL_KEY_PREFIX = 'erasure';
export const JOURNAL_VERSION_PREFIX = 'v1-';
export const JOURNAL_KEY_MAX_LENGTH = 200;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

export type JournalStoreErrorCode =
  | 'JOURNAL_INVALID'
  | 'JOURNAL_CONFLICT'
  | 'JOURNAL_WRITE_FAILED'
  | 'JOURNAL_READ_FAILED';

export class JournalStoreError extends Error {
  readonly code: JournalStoreErrorCode;
  readonly resultCode: string;

  constructor(code: JournalStoreErrorCode, message: string) {
    super(message);
    this.name = 'JournalStoreError';
    this.code = code;
    this.resultCode = code;
  }
}

export interface JournalEntry {
  readonly userId: string;
  readonly erasedAt: string;
  readonly version: string;
}

export interface JournalReceipt {
  readonly key: string;
  readonly userId: string;
  readonly version: string;
  readonly erasedAt: string;
  /** true when this call created the object; false when an identical-version retry was accepted. */
  readonly created: boolean;
}

export interface JournalStore {
  put(entry: JournalEntry): Promise<JournalReceipt>;
  get(userId: string): Promise<JournalEntry | null>;
}

export function isOpaqueUserId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function journalKeyForUser(userId: string): string {
  if (!isOpaqueUserId(userId)) {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal user id must be a lowercase UUID');
  }
  return `${JOURNAL_KEY_PREFIX}/${userId}.json`;
}

// Deterministic version derived from the immutable job fields (opaque user id and the job's
// requested_at). Retries of the same erasure job therefore present an identical payload and the
// conditional create is accepted as an idempotent retry.
export function journalVersionFor(userId: string, requestedAt: Date): string {
  if (!isOpaqueUserId(userId)) {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal user id must be a lowercase UUID');
  }
  if (!(requestedAt instanceof Date) || Number.isNaN(requestedAt.getTime())) {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal timestamp is invalid');
  }
  const digest = createHash('sha256')
    .update(`seer:erasure-journal:v1:${userId}:${requestedAt.toISOString()}`)
    .digest('hex');
  return `${JOURNAL_VERSION_PREFIX}${digest.slice(0, 32)}`;
}

export function journalEntryFor(userId: string, requestedAt: Date): JournalEntry {
  return {
    userId,
    erasedAt: requestedAt.toISOString(),
    version: journalVersionFor(userId, requestedAt),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateJournalEntry(value: unknown): JournalEntry {
  if (!isRecord(value)) {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal payload must be a JSON object');
  }
  const keys = Object.keys(value).sort();
  if (keys.length !== 3 || keys[0] !== 'erasedAt' || keys[1] !== 'userId' || keys[2] !== 'version') {
    throw new JournalStoreError(
      'JOURNAL_INVALID',
      'journal payload must contain only userId, erasedAt and version',
    );
  }
  const userId = value['userId'];
  const erasedAt = value['erasedAt'];
  const version = value['version'];
  if (typeof userId !== 'string' || !isOpaqueUserId(userId)) {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal payload userId must be a lowercase UUID');
  }
  if (typeof erasedAt !== 'string') {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal payload erasedAt must be an ISO timestamp');
  }
  const parsedTime = new Date(erasedAt);
  if (Number.isNaN(parsedTime.getTime()) || parsedTime.toISOString() !== erasedAt) {
    throw new JournalStoreError(
      'JOURNAL_INVALID',
      'journal payload erasedAt must be a canonical UTC ISO timestamp',
    );
  }
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
    throw new JournalStoreError('JOURNAL_INVALID', 'journal payload version is invalid');
  }
  return { userId, erasedAt, version };
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

export interface FilesystemJournalStoreOptions {
  readonly directory: string;
}

export class FilesystemJournalStore implements JournalStore {
  readonly directory: string;

  constructor(options: FilesystemJournalStoreOptions) {
    if (!options.directory || options.directory.trim() === '') {
      throw new Error('filesystem journal directory is required');
    }
    this.directory = path.resolve(options.directory);
  }

  private objectPath(userId: string): { key: string; filePath: string } {
    const key = journalKeyForUser(userId);
    const filePath = path.join(this.directory, ...key.split('/'));
    const resolved = path.resolve(filePath);
    if (resolved !== path.join(this.directory, ...key.split('/'))) {
      throw new JournalStoreError('JOURNAL_INVALID', 'journal object path escapes the store');
    }
    return { key, filePath: resolved };
  }

  private async readObject(userId: string): Promise<{ entry: JournalEntry; raw: string } | null> {
    const { key, filePath } = this.objectPath(userId);
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return null;
      throw new JournalStoreError('JOURNAL_READ_FAILED', 'journal object could not be read');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new JournalStoreError('JOURNAL_INVALID', 'journal object is not valid JSON');
    }
    const entry = validateJournalEntry(parsed);
    const expectedUserId = key.slice(JOURNAL_KEY_PREFIX.length + 1, -'.json'.length);
    if (entry.userId !== expectedUserId) {
      throw new JournalStoreError('JOURNAL_INVALID', 'journal object user id does not match its key');
    }
    return { entry, raw };
  }

  async put(entry: JournalEntry): Promise<JournalReceipt> {
    const valid = validateJournalEntry(entry);
    const { key, filePath } = this.objectPath(valid.userId);
    const payload = `${JSON.stringify({
      userId: valid.userId,
      erasedAt: valid.erasedAt,
      version: valid.version,
    })}\n`;

    try {
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      const handle = await open(filePath, 'wx', 0o600);
      try {
        await handle.writeFile(payload, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      return {
        key,
        userId: valid.userId,
        version: valid.version,
        erasedAt: valid.erasedAt,
        created: true,
      };
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) {
        if (error instanceof JournalStoreError) throw error;
        throw new JournalStoreError('JOURNAL_WRITE_FAILED', 'journal object could not be written');
      }
    }

    // The object already exists: accept it only when it carries the same version (idempotent
    // retry) and belongs to this opaque user id; any other version is a conflict.
    const existing = await this.readObject(valid.userId);
    if (existing === null) {
      throw new JournalStoreError('JOURNAL_WRITE_FAILED', 'journal object disappeared after conflict');
    }
    if (existing.entry.version !== valid.version) {
      throw new JournalStoreError('JOURNAL_CONFLICT', 'journal object exists with a different version');
    }
    return {
      key,
      userId: existing.entry.userId,
      version: existing.entry.version,
      erasedAt: existing.entry.erasedAt,
      created: false,
    };
  }

  async get(userId: string): Promise<JournalEntry | null> {
    const existing = await this.readObject(userId);
    return existing?.entry ?? null;
  }
}
