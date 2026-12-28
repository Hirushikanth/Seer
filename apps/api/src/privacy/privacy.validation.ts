// Strict request validation for POST /privacy-requests
// (docs/planning/07-API-Contract.md sections 4, 7 "Privacy contact form" and 8 PrivacyRequest).
// contact is 1-200 characters and message is 1-4000 characters (Unicode code points, matching
// the schema's char_length checks); both are required strings. Unknown fields and non-object
// bodies return 422 VALIDATION_FAILED with field errors and never echo request values.
import { SeerError, type ErrorField } from '../common/errors/index.js';
import type { PrivacyRequestInput } from './privacy.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
export const CONTACT_MAX_LENGTH = 200;
export const MESSAGE_MAX_LENGTH = 4000;
const ALLOWED_FIELDS = ['contact', 'message'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
}

function readBoundedString(
  body: Record<string, unknown>,
  key: 'contact' | 'message',
  maxLength: number,
  fields: ErrorField[],
): string | undefined {
  if (!Object.hasOwn(body, key) || body[key] === undefined) {
    fields.push({ path: key, code: 'REQUIRED', message: 'This field is required.' });
    return undefined;
  }
  const raw = body[key];
  if (typeof raw !== 'string') {
    fields.push({ path: key, code: 'INVALID_TYPE', message: 'This field must be a string.' });
    return undefined;
  }
  const length = codePointLength(raw);
  if (length < 1 || length > maxLength) {
    fields.push({
      path: key,
      code: 'INVALID_LENGTH',
      message: `Must be 1-${String(maxLength)} characters.`,
    });
    return undefined;
  }
  return raw;
}

export function parsePrivacyRequestBody(body: unknown): PrivacyRequestInput {
  if (!isPlainObject(body)) {
    throw validationFailed([
      { path: 'body', code: 'INVALID_TYPE', message: 'Request body must be a JSON object.' },
    ]);
  }
  const fields: ErrorField[] = [];
  const allowed = new Set<string>(ALLOWED_FIELDS);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      fields.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }
  const contact = readBoundedString(body, 'contact', CONTACT_MAX_LENGTH, fields);
  const message = readBoundedString(body, 'message', MESSAGE_MAX_LENGTH, fields);
  if (fields.length > 0) throw validationFailed(fields);
  return { contact: contact as string, message: message as string };
}
