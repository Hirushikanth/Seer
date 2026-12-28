// Strict request validation for category endpoints
// (docs/planning/07-API-Contract.md sections 4, 7 "Categories and built-ins" and 8 DTOs).
// Unknown fields (including systemKey and builtIn) are rejected with 422 VALIDATION_FAILED.
import { SeerError, type ErrorField } from '../../common/errors/index.js';
import { CATEGORY_KINDS, type CategoryKind } from './category.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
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

function readName(state: ValidationState, value: unknown): string | null {
  if (value === undefined) {
    pushField(state, 'name', 'REQUIRED', 'This field is required.');
    return null;
  }
  if (typeof value !== 'string') {
    pushField(state, 'name', 'INVALID_TYPE', 'This field must be a string.');
    return null;
  }
  const length = codePointLength(value);
  if (length < 1 || length > 100) {
    pushField(state, 'name', 'INVALID_LENGTH', 'Must be 1-100 characters.');
    return null;
  }
  return value;
}

function readKind(state: ValidationState, value: unknown): CategoryKind | null {
  if (value === undefined) {
    pushField(state, 'kind', 'REQUIRED', 'This field is required.');
    return null;
  }
  if (typeof value !== 'string' || !(CATEGORY_KINDS as readonly string[]).includes(value)) {
    pushField(state, 'kind', 'INVALID_VALUE', 'Choose INCOME or EXPENSE.');
    return null;
  }
  return value as CategoryKind;
}

function readParentId(
  state: ValidationState,
  value: unknown,
  allowNull: boolean,
): string | null | undefined {
  if (value === null) {
    if (allowNull) return null;
    pushField(state, 'parentId', 'INVALID_TYPE', 'This field must be a UUID string.');
    return undefined;
  }
  if (typeof value !== 'string') {
    pushField(state, 'parentId', 'INVALID_TYPE', 'This field must be a UUID string.');
    return undefined;
  }
  if (!UUID_PATTERN.test(value)) {
    pushField(state, 'parentId', 'INVALID_FORMAT', 'This field must be a UUID.');
    return undefined;
  }
  return value;
}

export interface ParsedCategoryCreate {
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
}

export function parseCategoryCreateBody(body: unknown): ParsedCategoryCreate {
  const state = newState();
  if (!isPlainObject(body)) {
    pushField(state, 'body', 'INVALID_TYPE', 'Request body must be a JSON object.');
    return finish(state);
  }
  rejectUnknownFields(state, body, ['name', 'kind', 'parentId']);
  const name = readName(state, body['name']);
  const kind = readKind(state, body['kind']);
  let parentId: string | null = null;
  if (Object.hasOwn(body, 'parentId') && body['parentId'] !== undefined) {
    const parsed = readParentId(state, body['parentId'], true);
    if (parsed !== undefined) parentId = parsed;
  }
  finishIfInvalid(state);
  return {
    name: name as string,
    kind: kind as CategoryKind,
    parentId,
  };
}

export interface ParsedCategoryUpdate {
  readonly hasName: boolean;
  readonly name: string | undefined;
  readonly hasParentId: boolean;
  readonly parentId: string | null | undefined;
  readonly hasKind: boolean;
  readonly kind: CategoryKind | undefined;
}

export function parseCategoryUpdateBody(body: unknown): ParsedCategoryUpdate {
  const state = newState();
  if (!isPlainObject(body)) {
    pushField(state, 'body', 'INVALID_TYPE', 'Request body must be a JSON object.');
    return finish(state);
  }
  rejectUnknownFields(state, body, ['name', 'parentId', 'kind']);
  if (Object.keys(body).length === 0) {
    pushField(state, 'body', 'REQUIRED', 'At least one field is required.');
  }
  let hasName = false;
  let name: string | undefined;
  if (Object.hasOwn(body, 'name')) {
    hasName = true;
    const parsed = readName(state, body['name']);
    if (parsed !== null) name = parsed;
  }
  let hasParentId = false;
  let parentId: string | null | undefined;
  if (Object.hasOwn(body, 'parentId')) {
    const parsed = readParentId(state, body['parentId'], true);
    if (parsed !== undefined) {
      hasParentId = true;
      parentId = parsed;
    }
  }
  let hasKind = false;
  let kind: CategoryKind | undefined;
  if (Object.hasOwn(body, 'kind')) {
    const parsed = readKind(state, body['kind']);
    if (parsed !== null) {
      hasKind = true;
      kind = parsed;
    }
  }
  finishIfInvalid(state);
  return { hasName, name, hasParentId, parentId, hasKind, kind };
}

export interface ParsedCategoryListQuery {
  readonly kind: CategoryKind | null;
  readonly includeArchived: boolean;
}

export function parseCategoryListQuery(query: unknown): ParsedCategoryListQuery {
  const state = newState();
  if (!isPlainObject(query)) {
    pushField(state, 'query', 'INVALID_TYPE', 'Query parameters must be an object.');
    return finish(state);
  }
  rejectUnknownFields(state, query, ['kind', 'includeArchived']);
  let kind: CategoryKind | null = null;
  if (Object.hasOwn(query, 'kind') && query['kind'] !== undefined) {
    const raw = query['kind'];
    if (typeof raw !== 'string' || !(CATEGORY_KINDS as readonly string[]).includes(raw)) {
      pushField(state, 'kind', 'INVALID_VALUE', 'Choose INCOME or EXPENSE.');
    } else {
      kind = raw as CategoryKind;
    }
  }
  let includeArchived = false;
  if (Object.hasOwn(query, 'includeArchived') && query['includeArchived'] !== undefined) {
    const raw = query['includeArchived'];
    if (raw === 'true') includeArchived = true;
    else if (raw === 'false') includeArchived = false;
    else pushField(state, 'includeArchived', 'INVALID_VALUE', 'Choose true or false.');
  }
  finishIfInvalid(state);
  return { kind, includeArchived };
}
