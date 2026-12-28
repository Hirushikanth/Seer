import {
  JsonCanonicalizeError,
  canonicalizeJson,
  canonicalizeJsonBytes,
} from './json-canonicalize.js';

function expectCanonicalizeError(
  value: unknown,
  kind: JsonCanonicalizeError['kind'],
): JsonCanonicalizeError {
  try {
    canonicalizeJson(value);
  } catch (error) {
    expect(error).toBeInstanceOf(JsonCanonicalizeError);
    const canonicalError = error as JsonCanonicalizeError;
    expect(canonicalError.kind).toBe(kind);
    return canonicalError;
  }
  throw new Error('expected JsonCanonicalizeError');
}

describe('RFC 8785 JSON canonicalization', () => {
  it('serializes primitives and integers per JCS', () => {
    expect(canonicalizeJson(null)).toBe('null');
    expect(canonicalizeJson(true)).toBe('true');
    expect(canonicalizeJson(false)).toBe('false');
    expect(canonicalizeJson(0)).toBe('0');
    expect(canonicalizeJson(-0)).toBe('0');
    expect(canonicalizeJson(1)).toBe('1');
    expect(canonicalizeJson(-1)).toBe('-1');
    expect(canonicalizeJson(42)).toBe('42');
    expect(canonicalizeJson(1000000000000000)).toBe('1000000000000000');
    expect(canonicalizeJson(Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
    expect(canonicalizeJson(1e21)).toBe('1e+21');
    expect(canonicalizeJson(-1e21)).toBe('-1e+21');
    expect(canonicalizeJsonBytes(42).equals(Buffer.from('42', 'utf8'))).toBe(true);
  });

  it('escapes strings per RFC 8785/ECMAScript quoting', () => {
    expect(canonicalizeJson('')).toBe('""');
    expect(canonicalizeJson('"\\/')).toBe('"\\"\\\\/"');
    expect(canonicalizeJson('a"b\\c/d')).toBe('"a\\"b\\\\c/d"');
    const allControls = Array.from({ length: 32 }, (_, index) =>
      String.fromCharCode(index),
    ).join('');
    const expectedControls = [
      '"',
      '\\u0000',
      '\\u0001',
      '\\u0002',
      '\\u0003',
      '\\u0004',
      '\\u0005',
      '\\u0006',
      '\\u0007',
      '\\b',
      '\\t',
      '\\n',
      '\\u000b',
      '\\f',
      '\\r',
      '\\u000e',
      '\\u000f',
      '\\u0010',
      '\\u0011',
      '\\u0012',
      '\\u0013',
      '\\u0014',
      '\\u0015',
      '\\u0016',
      '\\u0017',
      '\\u0018',
      '\\u0019',
      '\\u001a',
      '\\u001b',
      '\\u001c',
      '\\u001d',
      '\\u001e',
      '\\u001f',
      '"',
    ].join('');
    expect(canonicalizeJson(allControls)).toBe(expectedControls);

    // U+007F, U+2028, U+2029 and astral-plane characters stay literal.
    expect(canonicalizeJson('\u007f')).toBe('"\u007f"');
    expect(canonicalizeJson('\u2028\u2029')).toBe('"\u2028\u2029"');
    expect(canonicalizeJson('😀')).toBe('"😀"');
    expect(canonicalizeJson('€')).toBe('"€"');
    expect(canonicalizeJson('control:\u0001')).toBe('"control:\\u0001"');
    expect(JSON.parse(canonicalizeJson('a"b\\c\n😀'))).toBe('a"b\\c\n😀');
  });

  it('rejects lone surrogate code units', () => {
    expectCanonicalizeError('\ud800', 'INVALID_STRING');
    expectCanonicalizeError('\udc00', 'INVALID_STRING');
    expectCanonicalizeError('ok\ud83d', 'INVALID_STRING');
    expectCanonicalizeError({ '\ud800': 1 }, 'INVALID_STRING');
  });

  it('sorts object keys by UTF-16 code units (RFC 8785 section 3.2.3 example)', () => {
    const input = {
      '\u20ac': 'Euro Sign',
      '\r': 'Carriage Return',
      '\ufb33': 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '\ud83d\ude00': 'Emoji: Grinning Face',
      '\u0080': 'Control',
      '\u00f6': 'Latin Small Letter O With Diaeresis',
    };
    const expected = `{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}`;
    expect(canonicalizeJson(input)).toBe(expected);
  });

  it('preserves array order and sorts nested objects recursively', () => {
    const input = {
      b: [3, { z: null, a: true }],
      a: { y: [1, 2], x: false },
    };
    expect(canonicalizeJson(input)).toBe(
      '{"a":{"x":false,"y":[1,2]},"b":[3,{"a":true,"z":null}]}',
    );
    expect(canonicalizeJson([{ b: 1, a: 2 }, [3, { d: 4, c: 5 }]])).toBe(
      '[{"a":2,"b":1},[3,{"c":5,"d":4}]]',
    );
    expect(canonicalizeJson({})).toBe('{}');
    expect(canonicalizeJson([])).toBe('[]');
  });

  it('throws a clearly typed error for non-integer numbers instead of rounding', () => {
    for (const value of [1.5, -0.1, 0.0001, Number.NaN, Number.POSITIVE_INFINITY, -Infinity]) {
      expectCanonicalizeError(value, 'NON_INTEGER_NUMBER');
    }
    const nested = expectCanonicalizeError({ a: [1, 2.5] }, 'NON_INTEGER_NUMBER');
    expect(nested.path).toBe('$.a[1]');
  });

  it('rejects values outside the JSON DTO domain with UNSUPPORTED_TYPE', () => {
    for (const value of [
      undefined,
      1n,
      Symbol('s'),
      () => 1,
      new Date(0),
      new Map(),
      new (class Example {
        x = 1;
      })(),
      { a: undefined },
      { a: () => 1 },
    ]) {
      expectCanonicalizeError(value, 'UNSUPPORTED_TYPE');
    }
  });
});
