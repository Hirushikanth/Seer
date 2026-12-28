import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FilesystemJournalStore,
  JournalStoreError,
  journalEntryFor,
  journalKeyForUser,
  journalVersionFor,
  validateJournalEntry,
  type JournalEntry,
} from './journal-store.js';

const USER_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const REQUESTED_AT = new Date('2026-12-29T10:15:30.000Z');

let directory: string;
let store: FilesystemJournalStore;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'seer-journal-test-'));
  store = new FilesystemJournalStore({ directory });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('journal key, version and payload helpers', () => {
  it('derives the deterministic key erasure/<userId>.json', () => {
    expect(journalKeyForUser(USER_ID)).toBe(`erasure/${USER_ID}.json`);
    expect(() => journalKeyForUser('../escape')).toThrow(JournalStoreError);
    expect(() => journalKeyForUser('not-a-uuid')).toThrow(JournalStoreError);
    expect(() => journalKeyForUser(USER_ID.toUpperCase())).toThrow(JournalStoreError);
  });

  it('derives a deterministic version from the opaque user id and time', () => {
    const first = journalVersionFor(USER_ID, REQUESTED_AT);
    expect(first).toMatch(/^v1-[0-9a-f]{32}$/);
    expect(journalVersionFor(USER_ID, REQUESTED_AT)).toBe(first);
    expect(journalVersionFor(OTHER_ID, REQUESTED_AT)).not.toBe(first);
    expect(journalVersionFor(USER_ID, new Date('2026-12-29T10:15:31.000Z'))).not.toBe(first);
  });

  it('contains ONLY opaque user id, version and time in the payload shape', () => {
    const entry = journalEntryFor(USER_ID, REQUESTED_AT);
    expect(entry).toEqual({
      userId: USER_ID,
      erasedAt: '2026-12-29T10:15:30.000Z',
      version: journalVersionFor(USER_ID, REQUESTED_AT),
    });
    expect(Object.keys(entry).sort()).toEqual(['erasedAt', 'userId', 'version']);
    expect(entry.erasedAt).not.toContain('@');
  });

  it('rejects invalid payload shapes and non-canonical timestamps', () => {
    const valid = journalEntryFor(USER_ID, REQUESTED_AT);
    expect(validateJournalEntry(valid)).toEqual(valid);
    expect(() =>
      validateJournalEntry({ ...valid, note: 'extra' } as unknown as JournalEntry),
    ).toThrow(/userId, erasedAt and version/);
    expect(() =>
      validateJournalEntry({ ...valid, erasedAt: '2026-12-29T10:15:30Z' }),
    ).toThrow(/canonical/);
    expect(() =>
      validateJournalEntry({ ...valid, erasedAt: 'not-a-time' }),
    ).toThrow(/canonical/);
    expect(() => validateJournalEntry({ ...valid, userId: 'nope' })).toThrow(/lowercase UUID/);
    expect(() => validateJournalEntry({ ...valid, version: 'v'.repeat(201) })).toThrow(/version/);
    expect(() => validateJournalEntry({ ...valid, version: 'bad version' })).toThrow(/version/);
  });
});

describe('FilesystemJournalStore conditional-create semantics', () => {
  it('creates the deterministic object with a durable receipt and reads it back', async () => {
    const entry = journalEntryFor(USER_ID, REQUESTED_AT);
    const receipt = await store.put(entry);

    expect(receipt).toEqual({
      key: `erasure/${USER_ID}.json`,
      userId: USER_ID,
      version: entry.version,
      erasedAt: entry.erasedAt,
      created: true,
    });
    expect(await store.get(USER_ID)).toEqual(entry);
    expect(await store.get(OTHER_ID)).toBeNull();

    const raw = await readFile(path.join(directory, 'erasure', `${USER_ID}.json`), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['erasedAt', 'userId', 'version']);
    expect(parsed).toEqual({
      userId: USER_ID,
      erasedAt: entry.erasedAt,
      version: entry.version,
    });
  });

  it('accepts an identical-version put as an idempotent retry without overwriting', async () => {
    const entry = journalEntryFor(USER_ID, REQUESTED_AT);
    const first = await store.put(entry);
    const before = await readFile(path.join(directory, 'erasure', `${USER_ID}.json`), 'utf8');

    const second = await store.put(entry);
    expect(second).toEqual({ ...first, created: false });
    expect(await readFile(path.join(directory, 'erasure', `${USER_ID}.json`), 'utf8')).toBe(before);
  });

  it('rejects a different version for an existing key as a conflict and keeps the original', async () => {
    const entry = journalEntryFor(USER_ID, REQUESTED_AT);
    await store.put(entry);

    const conflicting: JournalEntry = { ...entry, version: `${entry.version}-other` };
    await expect(store.put(conflicting)).rejects.toMatchObject({
      code: 'JOURNAL_CONFLICT',
      resultCode: 'JOURNAL_CONFLICT',
    });
    expect(await store.get(USER_ID)).toEqual(entry);
  });

  it('rejects corrupt, extra-key and key/user-mismatched journal files on read-back', async () => {
    const objectDir = path.join(directory, 'erasure');
    await mkdir(objectDir, { recursive: true });
    const file = path.join(objectDir, `${USER_ID}.json`);
    const entry = journalEntryFor(USER_ID, REQUESTED_AT);

    await writeFile(file, '{not json', 'utf8');
    await expect(store.get(USER_ID)).rejects.toMatchObject({ code: 'JOURNAL_INVALID' });
    await expect(store.put(entry)).rejects.toMatchObject({ code: 'JOURNAL_INVALID' });

    await writeFile(file, JSON.stringify({ ...entry, extra: true }), 'utf8');
    await expect(store.get(USER_ID)).rejects.toMatchObject({ code: 'JOURNAL_INVALID' });

    await writeFile(
      file,
      JSON.stringify({ ...entry, userId: OTHER_ID }),
      'utf8',
    );
    await expect(store.get(USER_ID)).rejects.toMatchObject({ code: 'JOURNAL_INVALID' });
  });

  it('validates user ids and timestamps before touching the filesystem', async () => {
    await expect(store.get('../escape')).rejects.toMatchObject({ code: 'JOURNAL_INVALID' });
    await expect(
      store.put({
        userId: USER_ID,
        erasedAt: 'not-a-canonical-time',
        version: 'v1-test',
      }),
    ).rejects.toMatchObject({ code: 'JOURNAL_INVALID' });
  });
});
