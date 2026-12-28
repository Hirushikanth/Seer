// Minimal hand-rolled ZIP writer (no external dependency): method 0 (stored, no compression),
// CRC-32 (standard IEEE 802.3 table-based), local file headers, central directory and the
// end-of-central-directory record. ASCII file names only. Sizes and offsets are plain 32-bit
// little-endian fields, so the writer refuses inputs that would need ZIP64.

export interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const VERSION_NEEDED = 20;
const VERSION_MADE_BY = 20;
const METHOD_STORED = 0;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

// Standard CRC-32 (polynomial 0xEDB88320, reflected, init 0xFFFFFFFF, final xor 0xFFFFFFFF).
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    const byte = data[index] ?? 0;
    const tableEntry = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = (tableEntry ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assertAsciiName(name: string): void {
  if (name.length === 0) throw new Error('ZIP entry name must not be empty');
  if (name.length > MAX_UINT16) throw new Error('ZIP entry name is too long');
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) {
      throw new Error('ZIP entry names must be printable ASCII');
    }
  }
}

// MS-DOS time/date fields derived from the UTC timestamp (2-second granularity, years 1980-2107).
function dosDateTime(modifiedAt: Date): { readonly time: number; readonly date: number } {
  const year = modifiedAt.getUTCFullYear();
  if (!Number.isFinite(modifiedAt.getTime()) || year < 1980 || year > 2107) {
    throw new Error('ZIP timestamp year must be between 1980 and 2107');
  }
  const hours = modifiedAt.getUTCHours();
  const minutes = modifiedAt.getUTCMinutes();
  const seconds = modifiedAt.getUTCSeconds();
  const time = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const date =
    (((year - 1980) & 0x7f) << 9) |
    (((modifiedAt.getUTCMonth() + 1) & 0x0f) << 5) |
    (modifiedAt.getUTCDate() & 0x1f);
  return { time, date };
}

export function createStoredZip(
  entries: readonly ZipEntry[],
  modifiedAt: Date = new Date(),
): Buffer {
  if (entries.length > MAX_UINT16) {
    throw new Error('ZIP entry count exceeds the classic archive limit');
  }
  const { time, date } = dosDateTime(modifiedAt);
  const seenNames = new Set<string>();
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    assertAsciiName(entry.name);
    if (seenNames.has(entry.name)) {
      throw new Error(`Duplicate ZIP entry name: ${entry.name}`);
    }
    seenNames.add(entry.name);
    const size = entry.data.length;
    if (size > MAX_UINT32) throw new Error('ZIP entry is too large for a 32-bit archive');
    if (offset > MAX_UINT32) throw new Error('ZIP archive requires ZIP64 offsets');
    const nameBytes = Buffer.from(entry.name, 'ascii');
    const checksum = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(0, 6); // general purpose bit flag
    local.writeUInt16LE(METHOD_STORED, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(size, 18); // compressed size
    local.writeUInt32LE(size, 22); // uncompressed size
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra field length
    localParts.push(local, nameBytes, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, 0);
    central.writeUInt16LE(VERSION_MADE_BY, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(0, 8); // general purpose bit flag
    central.writeUInt16LE(METHOD_STORED, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(size, 20); // compressed size
    central.writeUInt32LE(size, 24); // uncompressed size
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra field length
    central.writeUInt16LE(0, 32); // file comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal file attributes
    central.writeUInt32LE(0, 38); // external file attributes
    central.writeUInt32LE(offset, 42); // relative offset of local header
    centralParts.push(central, nameBytes);

    offset += 30 + nameBytes.length + size;
  }

  const centralDirectory = Buffer.concat(centralParts);
  if (centralDirectory.length > MAX_UINT32 || offset > MAX_UINT32) {
    throw new Error('ZIP archive requires ZIP64 sizes');
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16); // central directory offset
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}
