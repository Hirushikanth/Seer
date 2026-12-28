// Strict structural validation for DraftInput and the draft list query
// (docs/planning/07-API-Contract.md sections 1, 4, 7 "Drafts" and 8 DraftInput/DraftList).
//
// Drafts are incomplete EntryInputs: every field is optional, but present fields have the same
// format constraints as EntryInput. Validation here is structural only (JSON shape, enums, UUID
// and date formats, money string shape, string lengths, unique arrays). Domain validation
// (ownership, archive state, currency scale, date range relative to the user's time zone, linked
// refund rules and required-field completeness) happens when the draft is posted.
import {
  MAX_CURRENCY_DECIMAL_PLACES,
  MAX_TAGS_PER_ENTRY,
  isValidIsoDate,
  validateNonNegativeMoney,
  validatePositiveMoney,
} from '../../common/index.js';
import { SeerError, type ErrorField } from '../../common/errors/index.js';
import type { DraftInput } from './draft.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ENTRY_TYPES = ['INCOME', 'EXPENSE', 'TRANSFER', 'REFUND'] as const;
const COMMON_FIELDS = ['type', 'date', 'payee', 'notes', 'tagIds'] as const;
const TYPE_FIELDS: Readonly<Record<(typeof ENTRY_TYPES)[number], readonly string[]>> = {
  INCOME: [...COMMON_FIELDS, 'accountId', 'amount', 'categories'],
  EXPENSE: [...COMMON_FIELDS, 'accountId', 'amount', 'categories'],
  REFUND: [...COMMON_FIELDS, 'accountId', 'amount', 'categories', 'originalTransactionId'],
  TRANSFER: [
    ...COMMON_FIELDS,
    'sourceAccountId',
    'destinationAccountId',
    'amount',
    'amountSent',
    'amountReceived',
    'fee',
  ],
};
const ALL_DRAFT_FIELDS: readonly string[] = [
  'type',
  'date',
  'accountId',
  'amount',
  'categories',
  'sourceAccountId',
  'destinationAccountId',
  'amountSent',
  'amountReceived',
  'fee',
  'originalTransactionId',
  'payee',
  'notes',
  'tagIds',
];
const CATEGORY_LINE_FIELDS = ['categoryId', 'amount'] as const;
const PAYEE_MAX_LENGTH = 120;
const NOTES_MAX_LENGTH = 1000;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
}

function readString(
  body: Record<string, unknown>,
  key: string,
  path: string,
  errors: ErrorField[],
): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    errors.push({ path, code: 'INVALID_TYPE', message: 'This field must be a string.' });
    return undefined;
  }
  return value;
}

function readOptionalUuid(
  body: Record<string, unknown>,
  key: string,
  path: string,
  errors: ErrorField[],
): string | undefined {
  const value = readString(body, key, path, errors);
  if (value !== undefined && !UUID_PATTERN.test(value)) {
    errors.push({ path, code: 'INVALID_FORMAT', message: 'Enter a valid UUID.' });
    return undefined;
  }
  return value;
}

function readBoundedString(
  body: Record<string, unknown>,
  key: string,
  path: string,
  maxLength: number,
  errors: ErrorField[],
): string | undefined {
  const value = readString(body, key, path, errors);
  if (value !== undefined && codePointLength(value) > maxLength) {
    errors.push({
      path,
      code: 'TOO_LONG',
      message: `This field must be at most ${String(maxLength)} characters.`,
    });
    return undefined;
  }
  return value;
}

function readMoneyField(
  body: Record<string, unknown>,
  key: string,
  path: string,
  mode: 'POSITIVE' | 'NON_NEGATIVE',
  errors: ErrorField[],
): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  const result =
    mode === 'POSITIVE'
      ? validatePositiveMoney(value, MAX_CURRENCY_DECIMAL_PLACES)
      : validateNonNegativeMoney(value, MAX_CURRENCY_DECIMAL_PLACES);
  if (!result.ok) {
    errors.push({ path, code: result.code, message: result.message });
    return undefined;
  }
  return result.value;
}

function parseCategories(
  body: Record<string, unknown>,
  errors: ErrorField[],
): void {
  const raw = body['categories'];
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    errors.push({
      path: 'categories',
      code: 'INVALID_TYPE',
      message: 'This field must be an array.',
    });
    return;
  }
  if (raw.length === 0) {
    errors.push({
      path: 'categories',
      code: 'MIN_ITEMS',
      message: 'Add at least one category line.',
    });
    return;
  }
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const item: unknown = raw[index];
    const itemPath = `categories[${String(index)}]`;
    if (!isPlainObject(item)) {
      errors.push({
        path: itemPath,
        code: 'INVALID_TYPE',
        message: 'Category line must be a JSON object.',
      });
      continue;
    }
    for (const key of Object.keys(item)) {
      if (!(CATEGORY_LINE_FIELDS as readonly string[]).includes(key)) {
        errors.push({
          path: `${itemPath}.${key}`,
          code: 'UNKNOWN_FIELD',
          message: 'Unknown field.',
        });
      }
    }
    const categoryId = item['categoryId'];
    if (categoryId === undefined) {
      errors.push({
        path: `${itemPath}.categoryId`,
        code: 'REQUIRED',
        message: 'This field is required.',
      });
    } else if (typeof categoryId !== 'string') {
      errors.push({
        path: `${itemPath}.categoryId`,
        code: 'INVALID_TYPE',
        message: 'This field must be a string.',
      });
    } else if (!UUID_PATTERN.test(categoryId)) {
      errors.push({
        path: `${itemPath}.categoryId`,
        code: 'INVALID_FORMAT',
        message: 'Enter a valid UUID.',
      });
    } else if (seen.has(categoryId)) {
      errors.push({
        path: `${itemPath}.categoryId`,
        code: 'DUPLICATE_CATEGORY',
        message: 'Category lines must be unique.',
      });
    } else {
      seen.add(categoryId);
    }
    const amount = item['amount'];
    if (amount === undefined) {
      errors.push({
        path: `${itemPath}.amount`,
        code: 'REQUIRED',
        message: 'This field is required.',
      });
    } else {
      const result = validatePositiveMoney(amount, MAX_CURRENCY_DECIMAL_PLACES);
      if (!result.ok) {
        errors.push({
          path: `${itemPath}.amount`,
          code: result.code,
          message: result.message,
        });
      }
    }
  }
}

function parseTagIds(body: Record<string, unknown>, errors: ErrorField[]): void {
  const raw = body['tagIds'];
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    errors.push({ path: 'tagIds', code: 'INVALID_TYPE', message: 'This field must be an array.' });
    return;
  }
  if (raw.length > MAX_TAGS_PER_ENTRY) {
    errors.push({
      path: 'tagIds',
      code: 'TOO_MANY_ITEMS',
      message: `At most ${String(MAX_TAGS_PER_ENTRY)} tags are allowed.`,
    });
    return;
  }
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const value: unknown = raw[index];
    const itemPath = `tagIds[${String(index)}]`;
    if (typeof value !== 'string') {
      errors.push({ path: itemPath, code: 'INVALID_TYPE', message: 'This field must be a string.' });
      continue;
    }
    if (!UUID_PATTERN.test(value)) {
      errors.push({ path: itemPath, code: 'INVALID_FORMAT', message: 'Enter a valid UUID.' });
      continue;
    }
    if (seen.has(value)) {
      errors.push({ path: itemPath, code: 'DUPLICATE_TAG', message: 'Tags must be unique.' });
      continue;
    }
    seen.add(value);
  }
}

// Validates a DraftInput object structurally and returns the payload to store. Cross-field
// completeness and sum-to-amount checks are deferred to POST /transaction-drafts/{id}/post.
export function parseDraftInput(body: unknown): DraftInput {
  if (!isPlainObject(body)) {
    throw validationFailed([
      { path: 'body', code: 'INVALID_TYPE', message: 'Request body must be a JSON object.' },
    ]);
  }
  const errors: ErrorField[] = [];

  let type: (typeof ENTRY_TYPES)[number] | undefined;
  if (Object.hasOwn(body, 'type') && body['type'] !== undefined) {
    const rawType = body['type'];
    if (typeof rawType !== 'string') {
      errors.push({ path: 'type', code: 'INVALID_TYPE', message: 'This field must be a string.' });
    } else if (!(ENTRY_TYPES as readonly string[]).includes(rawType)) {
      errors.push({
        path: 'type',
        code: 'INVALID_ENUM',
        message: 'Choose a valid entry type.',
      });
    } else {
      type = rawType as (typeof ENTRY_TYPES)[number];
    }
  }

  const allowed = type === undefined ? ALL_DRAFT_FIELDS : TYPE_FIELDS[type];
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(body)) {
    if (!allowedSet.has(key)) {
      errors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }

  if (Object.hasOwn(body, 'date') && body['date'] !== undefined) {
    const date = body['date'];
    if (typeof date !== 'string') {
      errors.push({ path: 'date', code: 'INVALID_TYPE', message: 'This field must be a string.' });
    } else if (!isValidIsoDate(date)) {
      errors.push({
        path: 'date',
        code: 'INVALID_FORMAT',
        message: 'Enter a valid date in YYYY-MM-DD format.',
      });
    }
  }

  readOptionalUuid(body, 'accountId', 'accountId', errors);
  readOptionalUuid(body, 'sourceAccountId', 'sourceAccountId', errors);
  readOptionalUuid(body, 'destinationAccountId', 'destinationAccountId', errors);
  readOptionalUuid(body, 'originalTransactionId', 'originalTransactionId', errors);

  readMoneyField(body, 'amount', 'amount', 'POSITIVE', errors);
  readMoneyField(body, 'amountSent', 'amountSent', 'POSITIVE', errors);
  readMoneyField(body, 'amountReceived', 'amountReceived', 'POSITIVE', errors);
  readMoneyField(body, 'fee', 'fee', 'NON_NEGATIVE', errors);

  parseCategories(body, errors);
  readBoundedString(body, 'payee', 'payee', PAYEE_MAX_LENGTH, errors);
  readBoundedString(body, 'notes', 'notes', NOTES_MAX_LENGTH, errors);
  parseTagIds(body, errors);

  if (errors.length > 0) throw validationFailed(errors);
  return body;
}

export interface ParsedDraftListQuery {
  readonly limit: number;
  readonly cursor: string | null;
}

export function parseDraftListQuery(query: unknown): ParsedDraftListQuery {
  if (!isPlainObject(query)) {
    throw validationFailed([
      { path: 'query', code: 'INVALID_TYPE', message: 'Query parameters must be an object.' },
    ]);
  }
  const errors: ErrorField[] = [];
  for (const key of Object.keys(query)) {
    if (key !== 'limit' && key !== 'cursor') {
      errors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }
  let limit = 50;
  if (Object.hasOwn(query, 'limit') && query['limit'] !== undefined) {
    const raw = query['limit'];
    if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
      errors.push({ path: 'limit', code: 'INVALID_VALUE', message: 'Limit must be an integer.' });
    } else {
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
        errors.push({
          path: 'limit',
          code: 'OUT_OF_RANGE',
          message: 'Limit must be between 1 and 100.',
        });
      } else {
        limit = parsed;
      }
    }
  }
  let cursor: string | null = null;
  if (Object.hasOwn(query, 'cursor') && query['cursor'] !== undefined) {
    const raw = query['cursor'];
    if (typeof raw !== 'string' || raw.length === 0) {
      // An invalid cursor is a 400, not a 422: validate it after field validation.
      errors.push({ path: 'cursor', code: 'INVALID_CURSOR', message: 'The cursor is not valid.' });
    } else {
      cursor = raw;
    }
  }
  if (errors.length > 0) {
    if (errors.some((error) => error.code === 'INVALID_CURSOR')) {
      // Keep field validation order stable: malformed limit/unknown fields still map to 422;
      // a well-formed query with only a bad cursor maps to 400 INVALID_CURSOR.
      const structural = errors.filter((error) => error.code !== 'INVALID_CURSOR');
      if (structural.length > 0) throw validationFailed(structural);
      throw SeerError.fromCode('INVALID_CURSOR');
    }
    throw validationFailed(errors);
  }
  return { limit, cursor };
}
