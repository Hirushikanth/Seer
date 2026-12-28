import { SeerError } from '../common/errors/index.js';
import { parseExportBody } from './export.validation.js';

function catchSeerError(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    if (error instanceof SeerError) return error;
    throw error;
  }
  throw new Error('expected SeerError');
}

describe('POST /profile/export body validation', () => {
  it('accepts json and csv formats', () => {
    expect(parseExportBody({ format: 'json' })).toBe('json');
    expect(parseExportBody({ format: 'csv' })).toBe('csv');
  });

  it('rejects missing, non-string and unknown formats with 422 VALIDATION_FAILED', () => {
    const missing = catchSeerError(() => parseExportBody({}));
    expect(missing.status).toBe(422);
    expect(missing.code).toBe('VALIDATION_FAILED');
    expect(missing.fields).toEqual([
      expect.objectContaining({ path: 'format', code: 'REQUIRED' }),
    ]);

    for (const body of [{ format: 'xml' }, { format: 'JSON' }, { format: '' }, { format: 'pdf' }]) {
      const invalid = catchSeerError(() => parseExportBody(body));
      expect(invalid.status).toBe(422);
      expect(invalid.code).toBe('VALIDATION_FAILED');
      expect(invalid.fields).toEqual([
        expect.objectContaining({ path: 'format', code: 'INVALID_ENUM' }),
      ]);
    }

    for (const value of [42, null, true, ['json'], { format: 'json' }]) {
      const wrongType = catchSeerError(() => parseExportBody({ format: value }));
      expect(wrongType.status).toBe(422);
      expect(wrongType.fields).toEqual([
        expect.objectContaining({ path: 'format', code: 'INVALID_TYPE' }),
      ]);
    }
  });

  it('rejects unknown fields and non-object bodies', () => {
    const unknown = catchSeerError(() => parseExportBody({ format: 'json', extra: true }));
    expect(unknown.status).toBe(422);
    expect(unknown.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'extra', code: 'UNKNOWN_FIELD' }),
      ]),
    );

    for (const body of [null, undefined, 'json', 42, ['json']]) {
      const invalid = catchSeerError(() => parseExportBody(body));
      expect(invalid.status).toBe(422);
      expect(invalid.code).toBe('VALIDATION_FAILED');
      expect(invalid.fields).toEqual([
        expect.objectContaining({ path: 'body', code: 'INVALID_TYPE' }),
      ]);
    }
  });

  it('never echoes request values in field messages', () => {
    const error = catchSeerError(() => parseExportBody({ format: 'secret-format-value' }));
    expect(JSON.stringify(error.fields)).not.toContain('secret-format-value');
  });
});
