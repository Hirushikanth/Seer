// RFC 8785 JSON Canonicalization Scheme (JCS) for the value domain used by Seer DTOs.
// Hand-rolled with no extra dependency.
//
// Value domain:
// - strings, null, booleans, arrays (order preserved), plain objects (keys sorted by UTF-16 code
//   units per RFC 8785 section 3.2.3) and numbers.
// - Numbers: API DTOs must not carry non-integer numbers (money and rates are decimal strings per
//   contract section 1). Integer numbers serialize per JCS/ECMAScript number serialization
//   (JavaScript JSON.stringify for integers matches RFC 8785 section 3.2.2.3); -0 becomes "0".
//   Any non-integer or non-finite number throws JsonCanonicalizeError with kind
//   'NON_INTEGER_NUMBER'. Callers turn that into 422 VALIDATION_FAILED at validation time (the
//   idempotency guard does this for request bodies); it is recorded as an explicit decision.
// - Strings follow ECMAScript JSON.stringify quoting: " and \ escaped, \b \t \n \f \r short
//   escapes, other U+0000..U+001F as lowercase \u00xx, all other Unicode characters literal
//   (including U+007F, U+2028, U+2029 and astral-plane characters). Lone surrogates are not valid
//   Unicode/JSON text (I-JSON) and throw kind 'INVALID_STRING'.
// - Only plain objects (Object.prototype or null prototype) and arrays are accepted; other object
//   types (Date, Map, class instances), undefined, bigint, symbol and function values throw kind
//   'UNSUPPORTED_TYPE'. Undefined object properties are rejected rather than omitted.

export type JsonCanonicalizeErrorKind =
  | 'NON_INTEGER_NUMBER'
  | 'UNSUPPORTED_TYPE'
  | 'INVALID_STRING';

export class JsonCanonicalizeError extends Error {
  readonly kind: JsonCanonicalizeErrorKind;
  readonly path: string;

  constructor(kind: JsonCanonicalizeErrorKind, message: string, path: string) {
    super(message);
    this.name = 'JsonCanonicalizeError';
    this.kind = kind;
    this.path = path;
  }
}

function escapeString(value: string, path: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x22) {
      out += '\\"';
      continue;
    }
    if (code === 0x5c) {
      out += '\\\\';
      continue;
    }
    if (code === 0x08) {
      out += '\\b';
      continue;
    }
    if (code === 0x09) {
      out += '\\t';
      continue;
    }
    if (code === 0x0a) {
      out += '\\n';
      continue;
    }
    if (code === 0x0c) {
      out += '\\f';
      continue;
    }
    if (code === 0x0d) {
      out += '\\r';
      continue;
    }
    if (code < 0x20) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        throw new JsonCanonicalizeError(
          'INVALID_STRING',
          'Strings must not contain lone surrogate code units.',
          path,
        );
      }
      // Valid surrogate pair: emit both UTF-16 code units literally (UTF-8 encodes the astral
      // character when the canonical string is serialized).
      out += value[i] ?? '';
      out += value[i + 1] ?? '';
      i += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new JsonCanonicalizeError(
        'INVALID_STRING',
        'Strings must not contain lone surrogate code units.',
        path,
      );
    }
    out += value[i] ?? '';
  }
  out += '"';
  return out;
}

function serializeNumber(value: number, path: string): string {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new JsonCanonicalizeError(
      'NON_INTEGER_NUMBER',
      'Only integer numbers can be canonicalized; send decimal money/rates as strings.',
      path,
    );
  }
  if (Object.is(value, -0)) return '0';
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new JsonCanonicalizeError('NON_INTEGER_NUMBER', 'Number cannot be serialized.', path);
  }
  return serialized;
}

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return escapeString(value, path);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return serializeNumber(value, path);
    case 'object':
      break;
    default:
      throw new JsonCanonicalizeError(
        'UNSUPPORTED_TYPE',
        `Unsupported JSON value type: ${typeof value}.`,
        path,
      );
  }

  if (Array.isArray(value)) {
    const items = value.map((item, index) => serialize(item, `${path}[${index}]`));
    return `[${items.join(',')}]`;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new JsonCanonicalizeError(
      'UNSUPPORTED_TYPE',
      'Only plain objects can be canonicalized.',
      path,
    );
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const members: string[] = [];
  for (const key of keys) {
    const item = record[key];
    if (item === undefined) {
      throw new JsonCanonicalizeError(
        'UNSUPPORTED_TYPE',
        'Undefined object properties are not JSON values.',
        `${path}.${key}`,
      );
    }
    members.push(`${escapeString(key, `${path}.${key}`)}:${serialize(item, `${path}.${key}`)}`);
  }
  return `{${members.join(',')}}`;
}

// Returns the RFC 8785 canonical JSON text. Throws JsonCanonicalizeError for values outside the
// supported DTO domain.
export function canonicalizeJson(value: unknown): string {
  return serialize(value, '$');
}

export function canonicalizeJsonBytes(value: unknown): Buffer {
  return Buffer.from(canonicalizeJson(value), 'utf8');
}
