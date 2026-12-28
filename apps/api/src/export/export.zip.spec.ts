import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, createStoredZip, type ZipEntry } from './export.zip.js';

interface ParsedZipEntry {
  readonly name: string;
  readonly data: Buffer;
  readonly crc: number;
  readonly method: number;
  readonly localHeaderOffset: number;
}

interface ParsedZip {
  readonly entries: ParsedZipEntry[];
  readonly centralDirectoryOffset: number;
  readonly centralDirectorySize: number;
}

// Minimal in-test reader: walks the EOCD record, the central directory and each local header.
function readStoredZip(buffer: Buffer): ParsedZip {
  const eocdOffset = buffer.length - 22;
  expect(eocdOffset).toBeGreaterThanOrEqual(0);
  expect(buffer.readUInt32LE(eocdOffset)).toBe(0x06054b50);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  expect(buffer.readUInt16LE(eocdOffset + 20)).toBe(0); // no archive comment
  expect(centralOffset + centralSize).toBe(eocdOffset);

  const entries: ParsedZipEntry[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = buffer.readUInt16LE(cursor + 10);
    const centralCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('ascii');
    cursor += 46 + nameLength + extraLength + commentLength;

    expect(buffer.readUInt32LE(localOffset)).toBe(0x04034b50);
    expect(buffer.readUInt16LE(localOffset + 8)).toBe(method);
    expect(buffer.readUInt32LE(localOffset + 14)).toBe(centralCrc);
    expect(buffer.readUInt32LE(localOffset + 18)).toBe(compressedSize);
    expect(buffer.readUInt32LE(localOffset + 22)).toBe(uncompressedSize);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const localName = buffer
      .subarray(localOffset + 30, localOffset + 30 + localNameLength)
      .toString('ascii');
    expect(localName).toBe(name);
    expect(compressedSize).toBe(uncompressedSize);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = Buffer.from(buffer.subarray(dataStart, dataStart + compressedSize));
    expect(crc32(data)).toBe(centralCrc);
    entries.push({ name, data, crc: centralCrc, method, localHeaderOffset: localOffset });
  }
  expect(cursor).toBe(centralOffset + centralSize);
  return { entries, centralDirectoryOffset: centralOffset, centralDirectorySize: centralSize };
}

describe('stored ZIP writer', () => {
  it('computes standard CRC-32 values', () => {
    expect(crc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
    expect(crc32(Buffer.from('The quick brown fox jumps over the lazy dog', 'ascii'))).toBe(
      0x414fa339,
    );
  });

  it('round-trips a single entry with local header, central directory and EOCD', () => {
    const content = Buffer.from('id,name\n1,"=SUM(A1)"\n', 'utf8');
    const zip = createStoredZip(
      [{ name: 'transactions.csv', data: content }],
      new Date(Date.UTC(2026, 11, 29, 10, 30, 42)),
    );
    const parsed = readStoredZip(zip);
    expect(parsed.entries).toHaveLength(1);
    const entry = parsed.entries[0];
    expect(entry?.name).toBe('transactions.csv');
    expect(entry?.method).toBe(0);
    expect(entry?.localHeaderOffset).toBe(0);
    expect(entry?.data.equals(content)).toBe(true);
    expect(entry?.crc).toBe(crc32(content));
    expect(parsed.centralDirectoryOffset).toBe(30 + 'transactions.csv'.length + content.length);
    expect(parsed.centralDirectorySize).toBe(
      46 + 'transactions.csv'.length,
    );
  });

  it('round-trips multiple files, empty files and UTF-8 contents with exact CRCs', () => {
    const entries: ZipEntry[] = [
      { name: 'a.txt', data: Buffer.from('hello', 'utf8') },
      { name: 'b.csv', data: Buffer.alloc(0) },
      { name: 'c.txt', data: Buffer.from('caf\u00e9 \u{1F600}\r\n', 'utf8') },
      { name: 'd.bin', data: Buffer.from([0x00, 0xff, 0x10, 0x7f]) },
    ];
    const zip = createStoredZip(entries, new Date(Date.UTC(2026, 0, 2, 3, 4, 6)));
    const parsed = readStoredZip(zip);
    expect(parsed.entries.map((entry) => entry.name)).toEqual(['a.txt', 'b.csv', 'c.txt', 'd.bin']);
    expect(parsed.entries.map((entry) => entry.data)).toEqual(entries.map((entry) => entry.data));
    expect(parsed.entries.map((entry) => entry.crc)).toEqual(
      entries.map((entry) => crc32(entry.data)),
    );
    expect(parsed.entries[1]?.data.length).toBe(0);
    expect(parsed.entries[1]?.crc).toBe(crc32(Buffer.alloc(0)));
    // Local headers are laid out back to back in entry order.
    let offset = 0;
    for (const entry of entries) {
      expect(parsed.entries.find((parsedEntry) => parsedEntry.name === entry.name)?.localHeaderOffset).toBe(
        offset,
      );
      offset += 30 + entry.name.length + entry.data.length;
    }
  });

  it('rejects non-ASCII, empty, duplicate and out-of-range inputs', () => {
    expect(() => createStoredZip([{ name: 'caf\u00e9.csv', data: Buffer.alloc(0) }])).toThrow(
      /ASCII/,
    );
    expect(() => createStoredZip([{ name: '', data: Buffer.alloc(0) }])).toThrow(/empty/);
    expect(() =>
      createStoredZip([
        { name: 'a.csv', data: Buffer.from('1') },
        { name: 'a.csv', data: Buffer.from('2') },
      ]),
    ).toThrow(/Duplicate/);
    expect(() =>
      createStoredZip([{ name: 'a.csv', data: Buffer.alloc(0) }], new Date(Date.UTC(1970, 0, 1))),
    ).toThrow(/1980/);
  });

  const hasUnzip = existsSync('/usr/bin/unzip');
  (hasUnzip ? it : it.skip)('is accepted by the system unzip tool (-t and -l)', () => {
    const directory = mkdtempSync(join(tmpdir(), 'seer-zip-'));
    try {
      const zipPath = join(directory, 'export.zip');
      const zip = createStoredZip(
        [
          { name: 'accounts.csv', data: Buffer.from('id,name\r\n1,Cash\r\n', 'utf8') },
          { name: 'transactions.csv', data: Buffer.from('id,payee\r\n2,"\'=SUM(A1)"\r\n', 'utf8') },
          { name: 'empty.csv', data: Buffer.alloc(0) },
        ],
        new Date(Date.UTC(2026, 11, 29, 10, 0, 0)),
      );
      writeFileSync(zipPath, zip);

      const testResult = spawnSync('/usr/bin/unzip', ['-t', zipPath], { encoding: 'utf8' });
      expect(testResult.status).toBe(0);
      expect(testResult.stdout).toMatch(/No errors detected/);

      const listResult = spawnSync('/usr/bin/unzip', ['-l', zipPath], { encoding: 'utf8' });
      expect(listResult.status).toBe(0);
      expect(listResult.stdout).toContain('accounts.csv');
      expect(listResult.stdout).toContain('transactions.csv');
      expect(listResult.stdout).toContain('empty.csv');

      const preview = spawnSync('/usr/bin/unzip', ['-p', zipPath, 'transactions.csv'], {
        encoding: 'utf8',
      });
      expect(preview.status).toBe(0);
      expect(preview.stdout).toBe('id,payee\r\n2,"\'=SUM(A1)"\r\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
