import { SeerError } from '../common/errors/index.js';
import { parsePrivacyRequestBody } from './privacy.validation.js';

function catchSeerError(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    if (error instanceof SeerError) return error;
    throw error;
  }
  throw new Error('expected SeerError');
}

function fieldsFor(body: unknown): Array<{ path: string; code: string; message: string }> {
  const error = catchSeerError(() => parsePrivacyRequestBody(body));
  expect(error.status).toBe(422);
  expect(error.code).toBe('VALIDATION_FAILED');
  return [...(error.fields ?? [])];
}

describe('POST /privacy-requests body validation', () => {
  it('accepts minimum and maximum lengths and returns the values unchanged', () => {
    expect(parsePrivacyRequestBody({ contact: 'a', message: 'b' })).toEqual({
      contact: 'a',
      message: 'b',
    });
    const contact200 = 'c'.repeat(200);
    const message4000 = 'm'.repeat(4000);
    expect(parsePrivacyRequestBody({ contact: contact200, message: message4000 })).toEqual({
      contact: contact200,
      message: message4000,
    });
    const padded = { contact: '  spaced@example.com  ', message: '  leading and trailing  ' };
    expect(parsePrivacyRequestBody(padded)).toEqual(padded);
  });

  it('rejects contact of 0, 201+ characters and message of 0, 4001+ characters', () => {
    expect(fieldsFor({ contact: '', message: 'ok' })).toEqual([
      expect.objectContaining({ path: 'contact', code: 'INVALID_LENGTH' }),
    ]);
    expect(fieldsFor({ contact: 'c'.repeat(201), message: 'ok' })).toEqual([
      expect.objectContaining({ path: 'contact', code: 'INVALID_LENGTH' }),
    ]);
    expect(fieldsFor({ contact: 'ok', message: '' })).toEqual([
      expect.objectContaining({ path: 'message', code: 'INVALID_LENGTH' }),
    ]);
    expect(fieldsFor({ contact: 'ok', message: 'm'.repeat(4001) })).toEqual([
      expect.objectContaining({ path: 'message', code: 'INVALID_LENGTH' }),
    ]);
    const both = fieldsFor({ contact: 'x'.repeat(201), message: 'y'.repeat(4001) });
    expect(both).toEqual([
      expect.objectContaining({ path: 'contact', code: 'INVALID_LENGTH' }),
      expect.objectContaining({ path: 'message', code: 'INVALID_LENGTH' }),
    ]);
  });

  it('counts Unicode code points (not UTF-16 units) at the boundaries', () => {
    const contact200Emoji = '\u{1F600}'.repeat(200);
    expect(contact200Emoji.length).toBe(400);
    expect(parsePrivacyRequestBody({ contact: contact200Emoji, message: 'ok' })).toEqual({
      contact: contact200Emoji,
      message: 'ok',
    });
    expect(fieldsFor({ contact: '\u{1F600}'.repeat(201), message: 'ok' })).toEqual([
      expect.objectContaining({ path: 'contact', code: 'INVALID_LENGTH' }),
    ]);
  });

  it('reports missing fields as REQUIRED and non-strings as INVALID_TYPE', () => {
    expect(fieldsFor({})).toEqual([
      expect.objectContaining({ path: 'contact', code: 'REQUIRED' }),
      expect.objectContaining({ path: 'message', code: 'REQUIRED' }),
    ]);
    expect(fieldsFor({ contact: undefined, message: undefined })).toEqual([
      expect.objectContaining({ path: 'contact', code: 'REQUIRED' }),
      expect.objectContaining({ path: 'message', code: 'REQUIRED' }),
    ]);
    for (const bad of [42, null, true, [], {}, ['x']]) {
      const fields = fieldsFor({ contact: bad, message: 'ok' });
      expect(fields).toEqual([
        expect.objectContaining({ path: 'contact', code: 'INVALID_TYPE' }),
      ]);
    }
    expect(fieldsFor({ contact: 'ok', message: { text: 'x' } })).toEqual([
      expect.objectContaining({ path: 'message', code: 'INVALID_TYPE' }),
    ]);
  });

  it('rejects unknown fields and non-object bodies', () => {
    const unknown = fieldsFor({ contact: 'ok', message: 'ok', userId: 'abc', extra: 1 });
    expect(unknown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'userId', code: 'UNKNOWN_FIELD' }),
        expect.objectContaining({ path: 'extra', code: 'UNKNOWN_FIELD' }),
      ]),
    );
    for (const body of [null, undefined, 'text', 42, true, ['ok']]) {
      expect(fieldsFor(body)).toEqual([
        expect.objectContaining({ path: 'body', code: 'INVALID_TYPE' }),
      ]);
    }
  });

  it('never echoes request values in field errors', () => {
    const secret = 'SECRET-VALUE-SHOULD-NOT-APPEAR';
    const fields = fieldsFor({ contact: `=${secret.repeat(30)}`, message: 12345 });
    expect(JSON.stringify(fields)).not.toContain(secret);
    expect(JSON.stringify(fields)).not.toContain('12345');
  });
});
