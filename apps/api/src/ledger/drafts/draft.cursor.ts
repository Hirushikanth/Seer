// Opaque base64url cursor for the draft list keyset (updated_at DESC, id DESC)
// (docs/planning/07-API-Contract.md sections 5 Pagination and 7 Drafts).
import { isValidIsoDate } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';

export interface DraftCursor {
  // Exact PostgreSQL timestamp text with microsecond precision (UTC).
  readonly updatedAtMicros: string;
  readonly id: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const TIMESTAMP_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/;
const MAX_CURSOR_LENGTH = 512;

export function encodeDraftCursor(cursor: DraftCursor): string {
  return Buffer.from(
    JSON.stringify({ u: cursor.updatedAtMicros, i: cursor.id }),
    'utf8',
  ).toString('base64url');
}

function validTimestamp(value: string): boolean {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) return false;
  const date = match[1] ?? '';
  if (!isValidIsoDate(date)) return false;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  return hour <= 23 && minute <= 59 && second <= 59;
}

export function decodeDraftCursor(raw: string): DraftCursor {
  if (
    raw.length === 0 ||
    raw.length > MAX_CURSOR_LENGTH ||
    !BASE64URL_PATTERN.test(raw)
  ) {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  const decoded = Buffer.from(raw, 'base64url');
  if (decoded.toString('base64url') !== raw) {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded.toString('utf8')) as unknown;
  } catch {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== 2 || keys[0] !== 'i' || keys[1] !== 'u') {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  const updatedAt = record['u'];
  const id = record['i'];
  if (
    typeof updatedAt !== 'string' ||
    typeof id !== 'string' ||
    !validTimestamp(updatedAt) ||
    !UUID_PATTERN.test(id)
  ) {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  return { updatedAtMicros: updatedAt, id };
}
