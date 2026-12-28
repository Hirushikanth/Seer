import { SeerError } from '../../common/errors/index.js';
import {
  normalizeTagName,
  parseTagListQuery,
  parseTagWriteBody,
} from './tag.validation.js';

function expectSeerError(fn: () => unknown, status: number, code: string): SeerError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    const seerError = error as SeerError;
    expect(seerError.status).toBe(status);
    expect(seerError.code).toBe(code);
    return seerError;
  }
  throw new Error('expected SeerError');
}

describe('tag request validation', () => {
  it('trims and NFC-normalizes tag names', () => {
    const decomposed = '  Cafe\u0301  ';
    expect(normalizeTagName(decomposed)).toBe('Caf\u00e9');
    expect(parseTagWriteBody({ name: '  Travel  ' })).toEqual({ name: 'Travel' });
  });

  it('rejects empty, whitespace-only and overlong names', () => {
    expectSeerError(() => parseTagWriteBody({ name: '   ' }), 422, 'VALIDATION_FAILED');
    expectSeerError(() => parseTagWriteBody({ name: 'x'.repeat(51) }), 422, 'VALIDATION_FAILED');
    expectSeerError(() => parseTagWriteBody({ name: 5 }), 422, 'VALIDATION_FAILED');
    expectSeerError(() => parseTagWriteBody({}), 422, 'VALIDATION_FAILED');
    expect(parseTagWriteBody({ name: 'x'.repeat(50) })).toEqual({ name: 'x'.repeat(50) });
  });

  it('rejects unknown fields', () => {
    const error = expectSeerError(
      () => parseTagWriteBody({ name: 'Travel', archivedAt: null }),
      422,
      'VALIDATION_FAILED',
    );
    expect(error.fields).toContainEqual(
      expect.objectContaining({ path: 'archivedAt', code: 'UNKNOWN_FIELD' }),
    );
  });

  it('parses list queries', () => {
    expect(parseTagListQuery({})).toEqual({ includeArchived: false });
    expect(parseTagListQuery({ includeArchived: 'true' })).toEqual({ includeArchived: true });
    expectSeerError(() => parseTagListQuery({ includeArchived: 'maybe' }), 422, 'VALIDATION_FAILED');
    expectSeerError(() => parseTagListQuery({ unknown: 'x' }), 422, 'VALIDATION_FAILED');
  });
});
