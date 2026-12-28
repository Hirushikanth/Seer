// Strict request parsing and domain validation for EntryInput and CorrectionRequest
// (docs/planning/07-API-Contract.md sections 1, 4, 7 "Rules the types do not express" and 8).
// Structural validation is pure and runs before a database transaction; domain validation loads
// the user's time zone, currencies, owned accounts/categories/tags and any original transaction
// inside the caller's app_user transaction, locking referenced rows before validating.
import { Injectable } from '@nestjs/common';
import type { QueryExecutor } from '../../db/index.js';
import { SeerError, type ErrorField } from '../../common/errors/index.js';
import {
  MAX_TAGS_PER_ENTRY,
  applyMoneySign,
  assertUserDate,
  compareMoney,
  isValidIsoDate,
  toMoneyFieldError,
  validateNonNegativeMoney,
  validatePositiveMoney,
} from '../../common/index.js';
import { addMoney, divideToRate, subtractMoney, sumMoney } from './decimal.js';
import type {
  AccountType,
  EntryType,
  ParsedCategoryLine,
  ParsedCorrectionRequest,
  ParsedEntryInput,
  ValidatedPostingInput,
  ValidatedPostingLine,
} from './transactions.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTRY_TYPES: readonly EntryType[] = ['INCOME', 'EXPENSE', 'TRANSFER', 'REFUND'];
const COMMON_FIELDS = ['type', 'date', 'payee', 'notes', 'tagIds'] as const;
const TYPE_FIELDS: Readonly<Record<EntryType, readonly string[]>> = {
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
const ALL_ENTRY_FIELDS = new Set<string>(Object.values(TYPE_FIELDS).flat());
const CATEGORY_LINE_FIELDS = ['categoryId', 'amount'] as const;
const PAYEE_MAX_LENGTH = 120;
const NOTES_MAX_LENGTH = 1000;

interface AccountRow {
  id: string;
  type: AccountType;
  currency: string;
  status: 'ACTIVE' | 'ARCHIVED';
  withdrawal_fee: string | null;
}

interface CategoryRow {
  id: string;
  kind: 'INCOME' | 'EXPENSE';
  archived: boolean;
}

interface OriginalTransactionRow {
  id: string;
  type: string;
  status: 'DRAFT' | 'POSTED';
  effective_date: string;
}

function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function joinPath(prefix: string, name: string): string {
  return prefix === '' ? name : `${prefix}.${name}`;
}

function codePointLength(value: string): number {
  return [...value].length;
}

function readOptionalString(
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

function readRequiredString(
  body: Record<string, unknown>,
  key: string,
  path: string,
  errors: ErrorField[],
): string | undefined {
  const value = body[key];
  if (value === undefined) {
    errors.push({ path, code: 'REQUIRED', message: 'This field is required.' });
    return undefined;
  }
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
  const value = readOptionalString(body, key, path, errors);
  if (value !== undefined && !UUID_PATTERN.test(value)) {
    errors.push({ path, code: 'INVALID_FORMAT', message: 'Enter a valid UUID.' });
    return undefined;
  }
  return value;
}

function readRequiredUuid(
  body: Record<string, unknown>,
  key: string,
  path: string,
  errors: ErrorField[],
): string | undefined {
  const value = readRequiredString(body, key, path, errors);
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
  const value = readOptionalString(body, key, path, errors);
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

function parseCategories(
  body: Record<string, unknown>,
  path: string,
  required: boolean,
  errors: ErrorField[],
): ParsedCategoryLine[] | undefined {
  const raw = body['categories'];
  if (raw === undefined) {
    if (required) errors.push({ path, code: 'REQUIRED', message: 'This field is required.' });
    return undefined;
  }
  if (!Array.isArray(raw)) {
    errors.push({ path, code: 'INVALID_TYPE', message: 'This field must be an array.' });
    return undefined;
  }
  if (raw.length === 0) {
    errors.push({ path, code: 'MIN_ITEMS', message: 'Add at least one category line.' });
    return undefined;
  }
  const lines: ParsedCategoryLine[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const item: unknown = raw[index];
    const itemPath = `${path}[${String(index)}]`;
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
    const categoryId = readRequiredUuid(item, 'categoryId', `${itemPath}.categoryId`, errors);
    const amount = readRequiredString(item, 'amount', `${itemPath}.amount`, errors);
    if (categoryId !== undefined) {
      if (seen.has(categoryId)) {
        errors.push({
          path: `${itemPath}.categoryId`,
          code: 'DUPLICATE_CATEGORY',
          message: 'Category lines must be unique.',
        });
      } else {
        seen.add(categoryId);
        lines.push({ categoryId, amount: amount ?? '' });
      }
    }
  }
  return lines;
}

function parseTagIds(
  body: Record<string, unknown>,
  path: string,
  errors: ErrorField[],
): string[] | undefined {
  const raw = body['tagIds'];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    errors.push({ path, code: 'INVALID_TYPE', message: 'This field must be an array.' });
    return undefined;
  }
  if (raw.length > MAX_TAGS_PER_ENTRY) {
    errors.push({
      path,
      code: 'TOO_MANY_ITEMS',
      message: `At most ${String(MAX_TAGS_PER_ENTRY)} tags are allowed.`,
    });
    return undefined;
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const value: unknown = raw[index];
    const itemPath = `${path}[${String(index)}]`;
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
    result.push(value);
  }
  return result;
}

// Pure structural parse of an EntryInput body. Rejects unknown fields, unknown entry types,
// missing/ill-typed fields, malformed UUIDs/dates and field combinations not allowed for the
// selected type. Monetary scale/positivity and date range are validated later with the currency
// and the user's time zone.
export function parseEntryInput(body: unknown, pathPrefix = ''): ParsedEntryInput {
  if (!isPlainObject(body)) {
    throw validationFailed([
      {
        path: pathPrefix === '' ? 'body' : pathPrefix,
        code: 'INVALID_TYPE',
        message: 'Request body must be a JSON object.',
      },
    ]);
  }
  const errors: ErrorField[] = [];
  const rawType = body['type'];
  let type: EntryType | undefined;
  if (rawType === undefined) {
    errors.push({
      path: joinPath(pathPrefix, 'type'),
      code: 'REQUIRED',
      message: 'This field is required.',
    });
  } else if (typeof rawType !== 'string') {
    errors.push({
      path: joinPath(pathPrefix, 'type'),
      code: 'INVALID_TYPE',
      message: 'This field must be a string.',
    });
  } else if (!(ENTRY_TYPES as readonly string[]).includes(rawType)) {
    errors.push({
      path: joinPath(pathPrefix, 'type'),
      code: 'INVALID_ENUM',
      message: 'Choose a valid entry type.',
    });
  } else {
    type = rawType as EntryType;
  }

  const allowed = type === undefined ? ALL_ENTRY_FIELDS : new Set<string>(TYPE_FIELDS[type]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      errors.push({
        path: joinPath(pathPrefix, key),
        code: 'UNKNOWN_FIELD',
        message: 'Unknown field.',
      });
    }
  }

  const datePath = joinPath(pathPrefix, 'date');
  const rawDate = readRequiredString(body, 'date', datePath, errors);
  if (rawDate !== undefined && !isValidIsoDate(rawDate)) {
    errors.push({
      path: datePath,
      code: 'INVALID_FORMAT',
      message: 'Enter a valid date in YYYY-MM-DD format.',
    });
  }

  const payee = readBoundedString(
    body,
    'payee',
    joinPath(pathPrefix, 'payee'),
    PAYEE_MAX_LENGTH,
    errors,
  );
  const notes = readBoundedString(
    body,
    'notes',
    joinPath(pathPrefix, 'notes'),
    NOTES_MAX_LENGTH,
    errors,
  );
  const tagIds = parseTagIds(body, joinPath(pathPrefix, 'tagIds'), errors);

  let accountId: string | undefined;
  let amount: string | undefined;
  let categories: ParsedCategoryLine[] | undefined;
  let sourceAccountId: string | undefined;
  let destinationAccountId: string | undefined;
  let amountSent: string | undefined;
  let amountReceived: string | undefined;
  let fee: string | undefined;
  let originalTransactionId: string | undefined;

  if (type === 'INCOME' || type === 'EXPENSE' || type === 'REFUND') {
    accountId = readRequiredUuid(body, 'accountId', joinPath(pathPrefix, 'accountId'), errors);
    amount = readRequiredString(body, 'amount', joinPath(pathPrefix, 'amount'), errors);
    categories = parseCategories(body, joinPath(pathPrefix, 'categories'), true, errors);
    if (type === 'REFUND') {
      originalTransactionId = readOptionalUuid(
        body,
        'originalTransactionId',
        joinPath(pathPrefix, 'originalTransactionId'),
        errors,
      );
    }
  } else if (type === 'TRANSFER') {
    sourceAccountId = readRequiredUuid(
      body,
      'sourceAccountId',
      joinPath(pathPrefix, 'sourceAccountId'),
      errors,
    );
    destinationAccountId = readRequiredUuid(
      body,
      'destinationAccountId',
      joinPath(pathPrefix, 'destinationAccountId'),
      errors,
    );
    amount = readOptionalString(body, 'amount', joinPath(pathPrefix, 'amount'), errors);
    amountSent = readOptionalString(body, 'amountSent', joinPath(pathPrefix, 'amountSent'), errors);
    amountReceived = readOptionalString(
      body,
      'amountReceived',
      joinPath(pathPrefix, 'amountReceived'),
      errors,
    );
    fee = readOptionalString(body, 'fee', joinPath(pathPrefix, 'fee'), errors);
  }

  if (errors.length > 0) throw validationFailed(errors);
  return {
    // type is guaranteed by the errors check above.
    type: type as EntryType,
    date: rawDate as string,
    accountId,
    amount,
    categories,
    sourceAccountId,
    destinationAccountId,
    amountSent,
    amountReceived,
    fee,
    originalTransactionId,
    payee,
    notes,
    tagIds,
  };
}

export function parseCorrectionRequest(body: unknown): ParsedCorrectionRequest {
  if (!isPlainObject(body)) {
    throw validationFailed([
      { path: 'body', code: 'INVALID_TYPE', message: 'Request body must be a JSON object.' },
    ]);
  }
  const errors: ErrorField[] = [];
  for (const key of Object.keys(body)) {
    if (key !== 'replacement') {
      errors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }
  if (body['replacement'] === undefined) {
    errors.push({ path: 'replacement', code: 'REQUIRED', message: 'This field is required.' });
  }
  if (errors.length > 0) throw validationFailed(errors);
  const replacement = parseEntryInput(body['replacement'], 'replacement');
  return { replacement };
}

function positiveMoneyField(
  value: string,
  decimalPlaces: number,
  currency: string,
  path: string,
  errors: ErrorField[],
): string | null {
  const result = validatePositiveMoney(value, decimalPlaces, currency);
  if (!result.ok) {
    errors.push(toMoneyFieldError(path, result));
    return null;
  }
  return result.value;
}

function nonNegativeMoneyField(
  value: string,
  decimalPlaces: number,
  currency: string,
  path: string,
  errors: ErrorField[],
): string | null {
  const result = validateNonNegativeMoney(value, decimalPlaces, currency);
  if (!result.ok) {
    errors.push(toMoneyFieldError(path, result));
    return null;
  }
  return result.value;
}

export interface ValidateEntryOptions {
  readonly pathPrefix?: string;
}

@Injectable()
export class EntryValidator {
  async validateEntry(
    client: QueryExecutor,
    userId: string,
    body: unknown,
    options: ValidateEntryOptions = {},
  ): Promise<ValidatedPostingInput> {
    const parsed = parseEntryInput(body, options.pathPrefix ?? '');
    return this.validateParsedEntry(client, userId, parsed, options);
  }

  async validateParsedEntry(
    client: QueryExecutor,
    userId: string,
    parsed: ParsedEntryInput,
    options: ValidateEntryOptions = {},
  ): Promise<ValidatedPostingInput> {
    const prefix = options.pathPrefix ?? '';
    const path = (name: string): string => joinPath(prefix, name);

    const userResult = await client.query<{ time_zone: string }>(
      'SELECT time_zone FROM users WHERE id = $1::uuid',
      [userId],
    );
    const timeZone = userResult.rows[0]?.time_zone ?? 'UTC';
    assertUserDate(parsed.date, path('date'), { timeZone });

    const currencyResult = await client.query<{ code: string; decimal_places: number }>(
      'SELECT code::text AS code, decimal_places::int AS decimal_places FROM currencies',
    );
    const decimalPlacesByCurrency = new Map<string, number>(
      currencyResult.rows.map((row) => [row.code.trim(), row.decimal_places]),
    );
    const decimalPlacesFor = (currency: string): number => {
      const places = decimalPlacesByCurrency.get(currency);
      if (places === undefined) throw new Error('Unsupported currency in ledger');
      return places;
    };

    if (parsed.type === 'TRANSFER') {
      return this.validateTransfer(client, userId, parsed, path, decimalPlacesFor);
    }
    return this.validateAccountEntry(client, userId, parsed, path, decimalPlacesFor);
  }

  private async validateAccountEntry(
    client: QueryExecutor,
    userId: string,
    parsed: ParsedEntryInput,
    path: (name: string) => string,
    decimalPlacesFor: (currency: string) => number,
  ): Promise<ValidatedPostingInput> {
    if (parsed.type === 'TRANSFER') throw new Error('Unexpected transfer in account entry');
    const accountId = parsed.accountId;
    const amountRaw = parsed.amount;
    const categoryLines = parsed.categories;
    if (accountId === undefined || amountRaw === undefined || categoryLines === undefined) {
      throw new Error('Parsed entry missing required fields');
    }

    const accounts = await this.lockAccounts(client, userId, [accountId]);
    const account = accounts.get(accountId);
    if (account === undefined) throw SeerError.fromCode('NOT_FOUND');
    const currency = account.currency;
    const places = decimalPlacesFor(currency);

    const moneyErrors: ErrorField[] = [];
    const amount = positiveMoneyField(amountRaw, places, currency, path('amount'), moneyErrors);
    const normalizedLines: ParsedCategoryLine[] = [];
    for (let index = 0; index < categoryLines.length; index += 1) {
      const line = categoryLines[index];
      if (line === undefined) continue;
      const lineAmount = positiveMoneyField(
        line.amount,
        places,
        currency,
        path(`categories[${String(index)}].amount`),
        moneyErrors,
      );
      if (lineAmount !== null) normalizedLines.push({ categoryId: line.categoryId, amount: lineAmount });
    }
    if (amount !== null && normalizedLines.length === categoryLines.length) {
      const categorySum = sumMoney(normalizedLines.map((line) => line.amount));
      if (compareMoney(categorySum, amount) !== 0) {
        moneyErrors.push({
          path: path('categories'),
          code: 'AMOUNT_MISMATCH',
          message: 'Category amounts must add up to the amount.',
        });
      }
    }
    if (moneyErrors.length > 0) throw validationFailed(moneyErrors);

    if (account.status !== 'ACTIVE') throw SeerError.fromCode('ACCOUNT_ARCHIVED');

    const categoryIds = categoryLines.map((line) => line.categoryId);
    const categories = await this.lockCategories(client, userId, categoryIds);
    const requiredKind = parsed.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    for (const categoryId of categoryIds) {
      const category = categories.get(categoryId);
      if (category === undefined) throw SeerError.fromCode('NOT_FOUND');
      if (category.kind !== requiredKind) throw SeerError.fromCode('CATEGORY_KIND_MISMATCH');
    }

    let linkedRefund = false;
    if (parsed.type === 'REFUND' && parsed.originalTransactionId !== undefined) {
      await this.validateLinkedRefund(
        client,
        userId,
        parsed,
        account,
        normalizedLines,
      );
      linkedRefund = true;
    }

    for (const categoryId of categoryIds) {
      const category = categories.get(categoryId);
      if (category === undefined) continue;
      if (category.archived && !linkedRefund) throw SeerError.fromCode('CATEGORY_ARCHIVED');
    }

    await this.validateTags(client, userId, parsed.tagIds ?? []);

    const postings: ValidatedPostingLine[] = [];
    if (parsed.type === 'INCOME') {
      postings.push({
        target: { kind: 'ACCOUNT', accountId },
        currency,
        amount: applyMoneySign(amount as string, 1),
      });
      for (const line of normalizedLines) {
        postings.push({
          target: { kind: 'CATEGORY', categoryId: line.categoryId },
          currency,
          amount: applyMoneySign(line.amount, -1),
        });
      }
    } else if (parsed.type === 'EXPENSE') {
      postings.push({
        target: { kind: 'ACCOUNT', accountId },
        currency,
        amount: applyMoneySign(amount as string, -1),
      });
      for (const line of normalizedLines) {
        postings.push({
          target: { kind: 'CATEGORY', categoryId: line.categoryId },
          currency,
          amount: applyMoneySign(line.amount, 1),
        });
      }
    } else {
      postings.push({
        target: { kind: 'ACCOUNT', accountId },
        currency,
        amount: applyMoneySign(amount as string, 1),
      });
      for (const line of normalizedLines) {
        postings.push({
          target: { kind: 'CATEGORY', categoryId: line.categoryId },
          currency,
          amount: applyMoneySign(line.amount, -1),
        });
      }
    }

    return {
      id: undefined,
      type: parsed.type,
      effectiveDate: parsed.date,
      payee: parsed.payee ?? null,
      notes: parsed.notes ?? null,
      tagIds: parsed.tagIds ?? [],
      originalTransactionId:
        parsed.type === 'REFUND' ? (parsed.originalTransactionId ?? null) : null,
      fx: null,
      postings,
      correction: null,
    };
  }

  private async validateTransfer(
    client: QueryExecutor,
    userId: string,
    parsed: ParsedEntryInput,
    path: (name: string) => string,
    decimalPlacesFor: (currency: string) => number,
  ): Promise<ValidatedPostingInput> {
    const sourceId = parsed.sourceAccountId;
    const destinationId = parsed.destinationAccountId;
    if (sourceId === undefined || destinationId === undefined) {
      throw new Error('Parsed transfer missing account ids');
    }
    const accounts = await this.lockAccounts(client, userId, [sourceId, destinationId]);
    const source = accounts.get(sourceId);
    const destination = accounts.get(destinationId);
    if (source === undefined || destination === undefined) throw SeerError.fromCode('NOT_FOUND');
    if (source.id === destination.id) {
      throw validationFailed([
        {
          path: path('destinationAccountId'),
          code: 'SAME_ACCOUNT',
          message: 'Choose a different destination account.',
        },
      ]);
    }

    const sourceCurrency = source.currency;
    const destinationCurrency = destination.currency;
    const sourcePlaces = decimalPlacesFor(sourceCurrency);
    const destinationPlaces = decimalPlacesFor(destinationCurrency);

    if (sourceCurrency === destinationCurrency) {
      return this.validateSameCurrencyTransfer(
        client,
        userId,
        parsed,
        source,
        destination,
        sourcePlaces,
        path,
      );
    }
    return this.validateCrossCurrencyTransfer(
      client,
      userId,
      parsed,
      source,
      destination,
      sourcePlaces,
      destinationPlaces,
      path,
    );
  }

  private async validateSameCurrencyTransfer(
    client: QueryExecutor,
    userId: string,
    parsed: ParsedEntryInput,
    source: AccountRow,
    destination: AccountRow,
    places: number,
    path: (name: string) => string,
  ): Promise<ValidatedPostingInput> {
    const currency = source.currency;
    const errors: ErrorField[] = [];
    if (parsed.amountSent !== undefined) {
      errors.push({
        path: path('amountSent'),
        code: 'UNKNOWN_FIELD',
        message: 'Not allowed for a same-currency transfer.',
      });
    }
    if (parsed.amountReceived !== undefined) {
      errors.push({
        path: path('amountReceived'),
        code: 'UNKNOWN_FIELD',
        message: 'Not allowed for a same-currency transfer.',
      });
    }
    if (parsed.amount === undefined) {
      errors.push({ path: path('amount'), code: 'REQUIRED', message: 'This field is required.' });
    }
    let amount: string | null = null;
    if (parsed.amount !== undefined) {
      amount = positiveMoneyField(parsed.amount, places, currency, path('amount'), errors);
    }
    let feeInput = parsed.fee;
    if (feeInput === undefined && source.type === 'BANK' && destination.type === 'CASH') {
      feeInput = source.withdrawal_fee ?? '0';
    }
    const fee = nonNegativeMoneyField(
      feeInput ?? '0',
      places,
      currency,
      path('fee'),
      errors,
    );
    if (errors.length > 0 || amount === null || fee === null) throw validationFailed(errors);

    if (source.status !== 'ACTIVE' || destination.status !== 'ACTIVE') {
      throw SeerError.fromCode('ACCOUNT_ARCHIVED');
    }

    const total = addMoney(amount, fee);
    const postings: ValidatedPostingLine[] = [
      {
        target: { kind: 'ACCOUNT', accountId: source.id },
        currency,
        amount: applyMoneySign(total, -1),
      },
      {
        target: { kind: 'ACCOUNT', accountId: destination.id },
        currency,
        amount: applyMoneySign(amount, 1),
      },
    ];
    if (compareMoney(fee, '0') > 0) {
      const bankChargesId = await this.findBankChargesCategoryId(client, userId);
      const categories = await this.lockCategories(client, userId, [bankChargesId]);
      const bankCharges = categories.get(bankChargesId);
      if (bankCharges === undefined) throw new Error('Built-in bank charges category missing');
      if (bankCharges.kind !== 'EXPENSE') throw SeerError.fromCode('CATEGORY_KIND_MISMATCH');
      if (bankCharges.archived) throw SeerError.fromCode('CATEGORY_ARCHIVED');
      postings.push({
        target: { kind: 'CATEGORY', categoryId: bankChargesId },
        currency,
        amount: applyMoneySign(fee, 1),
      });
    }

    await this.validateTags(client, userId, parsed.tagIds ?? []);
    return {
      id: undefined,
      type: 'TRANSFER',
      effectiveDate: parsed.date,
      payee: parsed.payee ?? null,
      notes: parsed.notes ?? null,
      tagIds: parsed.tagIds ?? [],
      originalTransactionId: null,
      fx: null,
      postings,
      correction: null,
    };
  }

  private async validateCrossCurrencyTransfer(
    client: QueryExecutor,
    userId: string,
    parsed: ParsedEntryInput,
    source: AccountRow,
    destination: AccountRow,
    sourcePlaces: number,
    destinationPlaces: number,
    path: (name: string) => string,
  ): Promise<ValidatedPostingInput> {
    const errors: ErrorField[] = [];
    if (parsed.amount !== undefined) {
      errors.push({
        path: path('amount'),
        code: 'UNKNOWN_FIELD',
        message: 'Not allowed for a cross-currency transfer.',
      });
    }
    let sent: string | null = null;
    let received: string | null = null;
    if (parsed.amountSent === undefined) {
      errors.push({ path: path('amountSent'), code: 'REQUIRED', message: 'This field is required.' });
    } else {
      sent = positiveMoneyField(
        parsed.amountSent,
        sourcePlaces,
        source.currency,
        path('amountSent'),
        errors,
      );
    }
    if (parsed.amountReceived === undefined) {
      errors.push({
        path: path('amountReceived'),
        code: 'REQUIRED',
        message: 'This field is required.',
      });
    } else {
      received = positiveMoneyField(
        parsed.amountReceived,
        destinationPlaces,
        destination.currency,
        path('amountReceived'),
        errors,
      );
    }
    const fee = nonNegativeMoneyField(
      parsed.fee ?? '0',
      sourcePlaces,
      source.currency,
      path('fee'),
      errors,
    );

    let cleared: string | null = null;
    let rate: string | null = null;
    if (errors.length === 0 && sent !== null && received !== null && fee !== null) {
      if (compareMoney(fee, sent) >= 0) {
        errors.push({
          path: path('fee'),
          code: 'FEE_NOT_LESS_THAN_AMOUNT',
          message: 'Fee must be less than the amount sent.',
        });
      } else {
        cleared = subtractMoney(sent, fee);
        try {
          rate = divideToRate(received, cleared);
        } catch {
          errors.push({
            path: path('amountReceived'),
            code: 'INVALID_RATE',
            message: 'The resulting exchange rate is out of range.',
          });
        }
      }
    }
    if (
      errors.length > 0 ||
      sent === null ||
      received === null ||
      fee === null ||
      cleared === null ||
      rate === null
    ) {
      throw validationFailed(errors);
    }

    if (source.status !== 'ACTIVE' || destination.status !== 'ACTIVE') {
      throw SeerError.fromCode('ACCOUNT_ARCHIVED');
    }

    const postings: ValidatedPostingLine[] = [
      {
        target: { kind: 'ACCOUNT', accountId: source.id },
        currency: source.currency,
        amount: applyMoneySign(sent, -1),
      },
    ];
    if (compareMoney(fee, '0') > 0) {
      const bankChargesId = await this.findBankChargesCategoryId(client, userId);
      const categories = await this.lockCategories(client, userId, [bankChargesId]);
      const bankCharges = categories.get(bankChargesId);
      if (bankCharges === undefined) throw new Error('Built-in bank charges category missing');
      if (bankCharges.kind !== 'EXPENSE') throw SeerError.fromCode('CATEGORY_KIND_MISMATCH');
      if (bankCharges.archived) throw SeerError.fromCode('CATEGORY_ARCHIVED');
      postings.push({
        target: { kind: 'CATEGORY', categoryId: bankChargesId },
        currency: source.currency,
        amount: applyMoneySign(fee, 1),
      });
    }
    postings.push(
      {
        target: { kind: 'SYSTEM', systemCode: 'FX_CLEARING' },
        currency: source.currency,
        amount: applyMoneySign(cleared, 1),
      },
      {
        target: { kind: 'SYSTEM', systemCode: 'FX_CLEARING' },
        currency: destination.currency,
        amount: applyMoneySign(received, -1),
      },
      {
        target: { kind: 'ACCOUNT', accountId: destination.id },
        currency: destination.currency,
        amount: applyMoneySign(received, 1),
      },
    );

    await this.validateTags(client, userId, parsed.tagIds ?? []);
    return {
      id: undefined,
      type: 'TRANSFER',
      effectiveDate: parsed.date,
      payee: parsed.payee ?? null,
      notes: parsed.notes ?? null,
      tagIds: parsed.tagIds ?? [],
      originalTransactionId: null,
      fx: { rate, rateDate: parsed.date, source: 'MANUAL' },
      postings,
      correction: null,
    };
  }

  private async validateLinkedRefund(
    client: QueryExecutor,
    userId: string,
    parsed: ParsedEntryInput,
    account: AccountRow,
    lines: readonly ParsedCategoryLine[],
  ): Promise<void> {
    const originalId = parsed.originalTransactionId;
    if (originalId === undefined) throw new Error('Linked refund missing original id');
    const originalResult = await client.query<OriginalTransactionRow>(
      `SELECT id::text AS id, type, status, effective_date::text AS effective_date
         FROM transactions
        WHERE user_id = $1::uuid AND id = $2::uuid
        FOR UPDATE`,
      [userId, originalId],
    );
    const original = originalResult.rows[0];
    if (original === undefined) throw SeerError.fromCode('NOT_FOUND');
    if (original.status !== 'POSTED' || original.type !== 'EXPENSE') {
      throw SeerError.fromCode('REFUND_ORIGINAL_INVALID');
    }
    if (parsed.date < original.effective_date) {
      throw SeerError.fromCode('REFUND_BEFORE_PURCHASE');
    }
    const reversed = await client.query<{ one: number }>(
      `SELECT 1 AS one FROM transactions
        WHERE user_id = $1::uuid AND original_transaction_id = $2::uuid
          AND type = 'REVERSAL' AND status = 'POSTED'
        LIMIT 1`,
      [userId, original.id],
    );
    if (reversed.rows.length > 0) throw SeerError.fromCode('PURCHASE_REVERSED');

    const originalCurrencyResult = await client.query<{ currency: string | null }>(
      `SELECT min(currency::text) AS currency FROM postings
        WHERE user_id = $1::uuid AND transaction_id = $2::uuid`,
      [userId, original.id],
    );
    const originalCurrency = originalCurrencyResult.rows[0]?.currency?.trim() ?? null;
    if (originalCurrency !== account.currency) throw SeerError.fromCode('CURRENCY_MISMATCH');

    const categoryAmountsResult = await client.query<{ category_id: string; amount: string }>(
      `SELECT l.category_id::text AS category_id, p.amount::text AS amount
         FROM postings p
         JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.user_id = $1::uuid AND p.transaction_id = $2::uuid AND l.kind = 'CATEGORY'`,
      [userId, original.id],
    );
    const originalCategoryAmounts = new Map<string, string>();
    for (const row of categoryAmountsResult.rows) {
      const previous = originalCategoryAmounts.get(row.category_id) ?? '0';
      originalCategoryAmounts.set(row.category_id, addMoney(previous, row.amount));
    }

    const previousRefundsResult = await client.query<{ category_id: string; amount: string }>(
      `SELECT l.category_id::text AS category_id, p.amount::text AS amount
         FROM transactions rt
         JOIN postings p ON p.transaction_id = rt.id AND p.user_id = rt.user_id
         JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE rt.user_id = $1::uuid AND rt.original_transaction_id = $2::uuid
          AND rt.type = 'REFUND' AND rt.status = 'POSTED'
          AND l.kind = 'CATEGORY'
          AND NOT EXISTS (
            SELECT 1 FROM transactions rr
             WHERE rr.user_id = rt.user_id AND rr.original_transaction_id = rt.id
               AND rr.type = 'REVERSAL' AND rr.status = 'POSTED'
          )`,
      [userId, original.id],
    );
    const previousRefundsByCategory = new Map<string, string>();
    for (const row of previousRefundsResult.rows) {
      const previous = previousRefundsByCategory.get(row.category_id) ?? '0';
      previousRefundsByCategory.set(
        row.category_id,
        addMoney(previous, applyMoneySign(row.amount, -1)),
      );
    }

    for (const line of lines) {
      const originalAmount = originalCategoryAmounts.get(line.categoryId);
      if (originalAmount === undefined || compareMoney(originalAmount, '0') <= 0) {
        throw SeerError.fromCode('REFUND_EXCEEDS_REMAINING');
      }
      const previousRefund = previousRefundsByCategory.get(line.categoryId) ?? '0';
      const remaining = subtractMoney(originalAmount, previousRefund);
      if (compareMoney(line.amount, remaining) > 0) {
        throw SeerError.fromCode('REFUND_EXCEEDS_REMAINING');
      }
    }
  }

  private async findBankChargesCategoryId(client: QueryExecutor, userId: string): Promise<string> {
    const result = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM categories
        WHERE user_id = $1::uuid AND system_key = 'expense_bank_charges'`,
      [userId],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('Built-in expense_bank_charges category missing');
    return id;
  }

  private async lockAccounts(
    client: QueryExecutor,
    userId: string,
    ids: readonly string[],
  ): Promise<Map<string, AccountRow>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const result = await client.query<AccountRow>(
      `SELECT id::text AS id, type, currency::text AS currency, status,
              withdrawal_fee::text AS withdrawal_fee
         FROM accounts
        WHERE user_id = $1::uuid AND id = ANY($2::uuid[])
        ORDER BY id
        FOR SHARE`,
      [userId, unique],
    );
    if (result.rows.length !== unique.length) throw SeerError.fromCode('NOT_FOUND');
    return new Map(
      result.rows.map((row) => [row.id, { ...row, currency: row.currency.trim() }]),
    );
  }

  private async lockCategories(
    client: QueryExecutor,
    userId: string,
    ids: readonly string[],
  ): Promise<Map<string, CategoryRow>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const result = await client.query<CategoryRow>(
      `SELECT id::text AS id, kind, (archived_at IS NOT NULL) AS archived
         FROM categories
        WHERE user_id = $1::uuid AND id = ANY($2::uuid[])
        ORDER BY id
        FOR SHARE`,
      [userId, unique],
    );
    if (result.rows.length !== unique.length) throw SeerError.fromCode('NOT_FOUND');
    return new Map(result.rows.map((row) => [row.id, row]));
  }

  private async validateTags(
    client: QueryExecutor,
    userId: string,
    tagIds: readonly string[],
  ): Promise<void> {
    const unique = [...new Set(tagIds)];
    if (unique.length === 0) return;
    const result = await client.query<{ id: string; archived: boolean }>(
      `SELECT id::text AS id, (archived_at IS NOT NULL) AS archived
         FROM tags
        WHERE user_id = $1::uuid AND id = ANY($2::uuid[])
        ORDER BY id
        FOR SHARE`,
      [userId, unique],
    );
    if (result.rows.length !== unique.length) throw SeerError.fromCode('NOT_FOUND');
    const archived = new Set(result.rows.filter((row) => row.archived).map((row) => row.id));
    for (const tagId of tagIds) {
      if (archived.has(tagId)) throw SeerError.fromCode('TAG_ARCHIVED');
    }
  }
}
