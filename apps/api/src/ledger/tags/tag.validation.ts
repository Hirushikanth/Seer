// Strict request validation for tag endpoints
// (docs/planning/07-API-Contract.md sections 4, 7 "Tags" and 8 DTOs).
// Tag names are trimmed and NFC-normalized; 1-50 Unicode code points. Unknown fields -> 422.
import { SeerError, type ErrorField } from '../../common/errors/index.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
}

export function normalizeTagName(raw: string): string {
  return raw.normalize('NFC').trim();
}

interface ValidationState {
  readonly fields: ErrorField[];
}

function newState(): ValidationState {
  return { fields: [] };
}

function finish(state: ValidationState): never {
  if (state.fields.length > 0) throw validationFailed(state.fields);
  throw new Error('Validation finished without a result');
}

function finishIfInvalid(state: ValidationState): void {
  if (state.fields.length > 0) finish(state);
}

function pushField(
  state: ValidationState,
  path: string,
  code: string,
  message: string,
): void {
  state.fields.push({ path, code, message });
}

function rejectUnknownFields(
  state: ValidationState,
  obj: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      pushField(state, key, 'UNKNOWN_FIELD', 'Unknown field.');
    }
  }
}

export interface ParsedTagWrite {
  readonly name: string;
}

export function parseTagWriteBody(body: unknown): ParsedTagWrite {
  const state = newState();
  if (!isPlainObject(body)) {
    pushField(state, 'body', 'INVALID_TYPE', 'Request body must be a JSON object.');
    return finish(state);
  }
  rejectUnknownFields(state, body, ['name']);
  let name: string | null = null;
  if (!Object.hasOwn(body, 'name') || body['name'] === undefined) {
    pushField(state, 'name', 'REQUIRED', 'This field is required.');
  } else if (typeof body['name'] !== 'string') {
    pushField(state, 'name', 'INVALID_TYPE', 'This field must be a string.');
  } else {
    const normalized = normalizeTagName(body['name']);
    const length = codePointLength(normalized);
    if (length < 1 || length > 50) {
      pushField(state, 'name', 'INVALID_LENGTH', 'Must be 1-50 characters.');
    } else {
      name = normalized;
    }
  }
  finishIfInvalid(state);
  return { name: name as string };
}

export interface ParsedTagListQuery {
  readonly includeArchived: boolean;
}

export function parseTagListQuery(query: unknown): ParsedTagListQuery {
  const state = newState();
  if (!isPlainObject(query)) {
    pushField(state, 'query', 'INVALID_TYPE', 'Query parameters must be an object.');
    return finish(state);
  }
  rejectUnknownFields(state, query, ['includeArchived']);
  let includeArchived = false;
  if (Object.hasOwn(query, 'includeArchived') && query['includeArchived'] !== undefined) {
    const raw = query['includeArchived'];
    if (raw === 'true') includeArchived = true;
    else if (raw === 'false') includeArchived = false;
    else pushField(state, 'includeArchived', 'INVALID_VALUE', 'Choose true or false.');
  }
  finishIfInvalid(state);
  return { includeArchived };
}
