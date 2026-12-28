// Strict request validation for POST /profile/export
// (docs/planning/07-API-Contract.md sections 4, 7 "Settings, export and deletion", 8
// ExportRequest). ExportRequest is { format: "json" | "csv" }; unknown fields and any other
// format are rejected with 422 VALIDATION_FAILED and field errors.
import { SeerError, type ErrorField } from '../common/errors/index.js';
import { EXPORT_FORMATS, type ExportFormat } from './export.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const ALLOWED_FIELDS = ['format'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseExportBody(body: unknown): ExportFormat {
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

  let format: ExportFormat | undefined;
  if (!Object.hasOwn(body, 'format') || body['format'] === undefined) {
    fields.push({ path: 'format', code: 'REQUIRED', message: 'This field is required.' });
  } else if (typeof body['format'] !== 'string') {
    fields.push({ path: 'format', code: 'INVALID_TYPE', message: 'This field must be a string.' });
  } else if (!(EXPORT_FORMATS as readonly string[]).includes(body['format'])) {
    fields.push({
      path: 'format',
      code: 'INVALID_ENUM',
      message: 'Choose json or csv.',
    });
  } else {
    format = body['format'] as ExportFormat;
  }

  if (fields.length > 0) throw validationFailed(fields);
  return format as ExportFormat;
}
