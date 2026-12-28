// Strict request validation for account endpoints
// (docs/planning/07-API-Contract.md sections 4, 7 "Accounts" and 8 DTOs).
// Unknown fields are rejected with 422 VALIDATION_FAILED; field messages are generic server copy
// and never echo request values.
import {
  applyMoneySign,
  dateFailureToSeerError,
  toMoneyFieldError,
  validateNonNegativeMoney,
  validatePositiveMoney,
  validateSignedMoney,
  validateUserDate,
  type DateValidationFailure,
  type ErrorField,
} from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import { formatMoneyToScale } from './account.money.js';
import {
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  SUPPORTED_CURRENCIES,
  type AccountStatus,
  type AccountType,
  type CurrencyCode,
} from './account.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function codePointLength(value: string): number {
  return [...value].length;
}

interface ValidationState {
  readonly fields: ErrorField[];
  dateRangeFailure: DateValidationFailure | null;
}

function newState(): ValidationState {
  return { fields: [], dateRangeFailure: null };
}

function fieldPath(prefix: string, key: string): string {
  return prefix === '' ? key : `${prefix}.${key}`;
}

function rejectUnknownFields(
  state: ValidationState,
  obj: Record<string, unknown>,
  allowed: readonly string[],
  prefix = '',
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      state.fields.push({
        path: fieldPath(prefix, key),
        code: 'UNKNOWN_FIELD',
        message: 'Unknown field.',
      });
    }
  }
}

function finish(state: ValidationState): never {
  if (state.fields.length > 0) {
    if (state.dateRangeFailure !== null) state.fields.push(state.dateRangeFailure.field);
    throw validationFailed(state.fields);
  }
  if (state.dateRangeFailure !== null) throw dateFailureToSeerError(state.dateRangeFailure);
  // Unreachable: callers only call finish when a structural problem exists or after all fields
  // validated; this guard keeps the return type never.
  throw new Error('Validation finished without a result');
}

function finishIfInvalid(state: ValidationState): void {
  if (state.fields.length > 0 || state.dateRangeFailure !== null) finish(state);
}

function pushField(
  state: ValidationState,
  path: string,
  code: string,
  message: string,
): void {
  state.fields.push({ path, code, message });
}

function readName(state: ValidationState, value: unknown, path: string, required: boolean): string | null {
  if (value === undefined) {
    if (required) pushField(state, path, 'REQUIRED', 'This field is required.');
    return null;
  }
  if (typeof value !== 'string') {
    pushField(state, path, 'INVALID_TYPE', 'This field must be a string.');
    return null;
  }
  const length = codePointLength(value);
  if (length < 1 || length > 100) {
    pushField(state, path, 'INVALID_LENGTH', 'Must be 1-100 characters.');
    return null;
  }
  return value;
}

function readDescription(
  state: ValidationState,
  value: unknown,
  path: string,
  allowNull: boolean,
): string | null | undefined {
  if (value === null) {
    if (allowNull) return null;
    pushField(state, path, 'INVALID_TYPE', 'This field must be a string.');
    return undefined;
  }
  if (typeof value !== 'string') {
    pushField(state, path, 'INVALID_TYPE', 'This field must be a string.');
    return undefined;
  }
  if (codePointLength(value) > 500) {
    pushField(state, path, 'INVALID_LENGTH', 'Must be at most 500 characters.');
    return undefined;
  }
  return value;
}

function readUserDate(
  state: ValidationState,
  value: unknown,
  path: string,
  timeZone: string,
): string | null {
  if (value === undefined) {
    pushField(state, path, 'REQUIRED', 'This field is required.');
    return null;
  }
  if (typeof value !== 'string') {
    pushField(state, path, 'INVALID_TYPE', 'This field must be a string.');
    return null;
  }
  const result = validateUserDate(value, path, { timeZone });
  if (result.ok) return result.value;
  if (result.kind === 'DATE_OUT_OF_RANGE') {
    if (state.dateRangeFailure === null) state.dateRangeFailure = result;
    return null;
  }
  state.fields.push(result.field);
  return null;
}

type MoneyMode = 'SIGNED' | 'POSITIVE' | 'NON_NEGATIVE';

function readMoney(
  state: ValidationState,
  value: unknown,
  path: string,
  decimalPlaces: number | null,
  currency: string | null,
  mode: MoneyMode,
  required: boolean,
): string | null {
  if (value === undefined) {
    if (required) pushField(state, path, 'REQUIRED', 'This field is required.');
    return null;
  }
  if (decimalPlaces === null) {
    // The currency itself failed validation (or is missing); avoid noisy decimal errors.
    return typeof value === 'string' ? value : null;
  }
  const label = currency ?? undefined;
  const result =
    mode === 'SIGNED'
      ? validateSignedMoney(value, decimalPlaces, label)
      : mode === 'POSITIVE'
        ? validatePositiveMoney(value, decimalPlaces, label)
        : validateNonNegativeMoney(value, decimalPlaces, label);
  if (!result.ok) {
    state.fields.push(toMoneyFieldError(path, result));
    return null;
  }
  return result.value;
}

function zeroMoney(decimalPlaces: number | null): string {
  return decimalPlaces === null ? '0' : formatMoneyToScale('0', decimalPlaces);
}

function isZeroDecimal(value: string): boolean {
  const unsigned = value.startsWith('-') ? value.slice(1) : value;
  return /^0+(\.0+)?$/.test(unsigned);
}

export interface ParsedOpeningBalance {
  readonly date: string;
  // Signed posting amount for the account's ledger account, formatted to currency scale.
  // Card debts are negative; zero means no posting is created.
  readonly accountAmount: string;
  readonly isZero: boolean;
}

function parseOpeningBalanceValue(
  state: ValidationState,
  raw: unknown,
  prefix: string,
  type: AccountType | null,
  currency: string | null,
  decimalPlaces: number | null,
  timeZone: string,
): ParsedOpeningBalance | null {
  if (!isPlainObject(raw)) {
    pushField(state, prefix, 'INVALID_TYPE', 'This field must be an object.');
    return null;
  }
  rejectUnknownFields(state, raw, ['date', 'amount', 'amountOwed'], prefix);
  const date = readUserDate(state, raw['date'], `${prefix}.date`, timeZone);
  const hasAmount = Object.hasOwn(raw, 'amount') && raw['amount'] !== undefined;
  const hasAmountOwed = Object.hasOwn(raw, 'amountOwed') && raw['amountOwed'] !== undefined;
  let accountAmount: string | null = null;
  if (type === 'CARD') {
    if (hasAmount) {
      pushField(state, `${prefix}.amount`, 'INVALID_FOR_TYPE', 'Use amountOwed for card accounts.');
    }
    if (hasAmountOwed) {
      const owed = readMoney(
        state,
        raw['amountOwed'],
        `${prefix}.amountOwed`,
        decimalPlaces,
        currency,
        'POSITIVE',
        true,
      );
      if (owed !== null) {
        const formatted = decimalPlaces === null ? owed : formatMoneyToScale(owed, decimalPlaces);
        accountAmount = applyMoneySign(formatted, -1);
      }
    } else {
      accountAmount = zeroMoney(decimalPlaces);
    }
  } else if (type !== null) {
    if (hasAmountOwed) {
      pushField(state, `${prefix}.amountOwed`, 'INVALID_FOR_TYPE', 'Use amount for non-card accounts.');
    }
    if (hasAmount) {
      const amount = readMoney(
        state,
        raw['amount'],
        `${prefix}.amount`,
        decimalPlaces,
        currency,
        'SIGNED',
        true,
      );
      if (amount !== null) {
        accountAmount = decimalPlaces === null ? amount : formatMoneyToScale(amount, decimalPlaces);
      }
    } else {
      accountAmount = zeroMoney(decimalPlaces);
    }
  }
  if (date === null || accountAmount === null) return null;
  return { date, accountAmount, isZero: isZeroDecimal(accountAmount) };
}

export interface ParsedAccountCreate {
  readonly name: string;
  readonly type: AccountType;
  readonly currency: CurrencyCode;
  readonly description: string | null;
  readonly openingBalance: ParsedOpeningBalance | null;
  readonly withdrawalFee: string | null;
  readonly creditLimit: string | null;
  readonly dueDay: number | null;
}

export function parseAccountCreateBody(
  body: unknown,
  decimalPlaces: number | null,
  timeZone: string,
): ParsedAccountCreate {
  const state = newState();
  if (!isPlainObject(body)) {
    pushField(state, 'body', 'INVALID_TYPE', 'Request body must be a JSON object.');
    return finish(state);
  }
  rejectUnknownFields(state, body, [
    'name',
    'type',
    'currency',
    'description',
    'openingBalance',
    'withdrawalFee',
    'creditLimit',
    'dueDay',
  ]);

  const name = readName(state, body['name'], 'name', true);

  let type: AccountType | null = null;
  const rawType = body['type'];
  if (rawType === undefined) {
    pushField(state, 'type', 'REQUIRED', 'This field is required.');
  } else if (
    typeof rawType !== 'string' ||
    !(ACCOUNT_TYPES as readonly string[]).includes(rawType)
  ) {
    pushField(state, 'type', 'INVALID_VALUE', 'Choose a valid account type.');
  } else {
    type = rawType as AccountType;
  }

  let currency: CurrencyCode | null = null;
  const rawCurrency = body['currency'];
  if (rawCurrency === undefined) {
    pushField(state, 'currency', 'REQUIRED', 'This field is required.');
  } else if (
    typeof rawCurrency !== 'string' ||
    !(SUPPORTED_CURRENCIES as readonly string[]).includes(rawCurrency)
  ) {
    pushField(state, 'currency', 'INVALID_VALUE', 'Choose a supported currency.');
  } else {
    currency = rawCurrency as CurrencyCode;
  }

  let description: string | null = null;
  if (Object.hasOwn(body, 'description') && body['description'] !== undefined) {
    const parsed = readDescription(state, body['description'], 'description', false);
    if (parsed !== undefined && parsed !== null) description = parsed;
  }

  let openingBalance: ParsedOpeningBalance | null = null;
  if (Object.hasOwn(body, 'openingBalance') && body['openingBalance'] !== undefined) {
    openingBalance = parseOpeningBalanceValue(
      state,
      body['openingBalance'],
      'openingBalance',
      type,
      currency,
      decimalPlaces,
      timeZone,
    );
  }

  let withdrawalFee: string | null = null;
  if (type === 'BANK') {
    const raw = body['withdrawalFee'];
    if (raw === undefined) {
      withdrawalFee = '0';
    } else {
      withdrawalFee = readMoney(
        state,
        raw,
        'withdrawalFee',
        decimalPlaces,
        currency,
        'NON_NEGATIVE',
        true,
      );
    }
  } else if (type !== null && Object.hasOwn(body, 'withdrawalFee') && body['withdrawalFee'] !== undefined) {
    pushField(state, 'withdrawalFee', 'INVALID_FOR_TYPE', 'Withdrawal fee applies only to bank accounts.');
  }

  let creditLimit: string | null = null;
  if (type === 'CARD') {
    const raw = body['creditLimit'];
    if (raw !== undefined && raw !== null) {
      creditLimit = readMoney(
        state,
        raw,
        'creditLimit',
        decimalPlaces,
        currency,
        'POSITIVE',
        false,
      );
    }
  } else if (
    type !== null &&
    Object.hasOwn(body, 'creditLimit') &&
    body['creditLimit'] !== undefined &&
    body['creditLimit'] !== null
  ) {
    pushField(state, 'creditLimit', 'INVALID_FOR_TYPE', 'Credit limit applies only to card accounts.');
  }

  let dueDay: number | null = null;
  if (type === 'CARD') {
    const raw = body['dueDay'];
    if (raw !== undefined && raw !== null) {
      if (typeof raw !== 'number') {
        pushField(state, 'dueDay', 'INVALID_TYPE', 'This field must be an integer.');
      } else if (!Number.isInteger(raw) || raw < 1 || raw > 31) {
        pushField(state, 'dueDay', 'INVALID_VALUE', 'Due day must be between 1 and 31.');
      } else {
        dueDay = raw;
      }
    }
  } else if (
    type !== null &&
    Object.hasOwn(body, 'dueDay') &&
    body['dueDay'] !== undefined &&
    body['dueDay'] !== null
  ) {
    pushField(state, 'dueDay', 'INVALID_FOR_TYPE', 'Due day applies only to card accounts.');
  }

  finishIfInvalid(state);
  return {
    name: name as string,
    type: type as AccountType,
    currency: currency as CurrencyCode,
    description,
    openingBalance,
    withdrawalFee,
    creditLimit,
    dueDay,
  };
}

export interface ParsedAccountUpdate {
  readonly hasName: boolean;
  readonly name: string | undefined;
  readonly hasDescription: boolean;
  readonly description: string | null | undefined;
  readonly hasWithdrawalFee: boolean;
  readonly withdrawalFee: string | undefined;
  readonly hasCreditLimit: boolean;
  readonly creditLimit: string | null | undefined;
  readonly hasDueDay: boolean;
  readonly dueDay: number | null | undefined;
}

export function parseAccountUpdateBody(
  body: unknown,
  type: AccountType,
  currency: string,
  decimalPlaces: number,
): ParsedAccountUpdate {
  const state = newState();
  if (!isPlainObject(body)) {
    pushField(state, 'body', 'INVALID_TYPE', 'Request body must be a JSON object.');
    return finish(state);
  }
  rejectUnknownFields(state, body, [
    'name',
    'description',
    'withdrawalFee',
    'creditLimit',
    'dueDay',
  ]);
  if (Object.keys(body).length === 0) {
    pushField(state, 'body', 'REQUIRED', 'At least one field is required.');
  }

  let hasName = false;
  let name: string | undefined;
  if (Object.hasOwn(body, 'name')) {
    hasName = true;
    const parsed = readName(state, body['name'], 'name', true);
    if (parsed !== null) name = parsed;
  }

  let hasDescription = false;
  let description: string | null | undefined;
  if (Object.hasOwn(body, 'description')) {
    hasDescription = true;
    description = readDescription(state, body['description'], 'description', true);
  }

  let hasWithdrawalFee = false;
  let withdrawalFee: string | undefined;
  if (Object.hasOwn(body, 'withdrawalFee')) {
    if (type === 'BANK') {
      const parsed = readMoney(
        state,
        body['withdrawalFee'],
        'withdrawalFee',
        decimalPlaces,
        currency,
        'NON_NEGATIVE',
        true,
      );
      if (parsed !== null) {
        hasWithdrawalFee = true;
        withdrawalFee = parsed;
      }
    } else {
      pushField(state, 'withdrawalFee', 'INVALID_FOR_TYPE', 'Withdrawal fee applies only to bank accounts.');
    }
  }

  let hasCreditLimit = false;
  let creditLimit: string | null | undefined;
  if (Object.hasOwn(body, 'creditLimit')) {
    const raw = body['creditLimit'];
    if (type === 'CARD') {
      if (raw === null) {
        hasCreditLimit = true;
        creditLimit = null;
      } else {
        const parsed = readMoney(
          state,
          raw,
          'creditLimit',
          decimalPlaces,
          currency,
          'POSITIVE',
          true,
        );
        if (parsed !== null) {
          hasCreditLimit = true;
          creditLimit = parsed;
        }
      }
    } else if (raw === null) {
      hasCreditLimit = true;
      creditLimit = null;
    } else {
      pushField(state, 'creditLimit', 'INVALID_FOR_TYPE', 'Credit limit applies only to card accounts.');
    }
  }

  let hasDueDay = false;
  let dueDay: number | null | undefined;
  if (Object.hasOwn(body, 'dueDay')) {
    const raw = body['dueDay'];
    if (type === 'CARD') {
      if (raw === null) {
        hasDueDay = true;
        dueDay = null;
      } else if (typeof raw !== 'number') {
        pushField(state, 'dueDay', 'INVALID_TYPE', 'This field must be an integer.');
      } else if (!Number.isInteger(raw) || raw < 1 || raw > 31) {
        pushField(state, 'dueDay', 'INVALID_VALUE', 'Due day must be between 1 and 31.');
      } else {
        hasDueDay = true;
        dueDay = raw;
      }
    } else if (raw === null) {
      hasDueDay = true;
      dueDay = null;
    } else {
      pushField(state, 'dueDay', 'INVALID_FOR_TYPE', 'Due day applies only to card accounts.');
    }
  }

  finishIfInvalid(state);
  return {
    hasName,
    name,
    hasDescription,
    description,
    hasWithdrawalFee,
    withdrawalFee,
    hasCreditLimit,
    creditLimit,
    hasDueDay,
    dueDay,
  };
}

export interface ParsedOpeningBalanceUpdate {
  readonly openingBalance: ParsedOpeningBalance | null;
}

export function parseOpeningBalanceUpdateBody(
  body: unknown,
  type: AccountType,
  currency: string,
  decimalPlaces: number,
  timeZone: string,
): ParsedOpeningBalanceUpdate {
  const state = newState();
  if (!isPlainObject(body)) {
    pushField(state, 'body', 'INVALID_TYPE', 'Request body must be a JSON object.');
    return finish(state);
  }
  rejectUnknownFields(state, body, ['openingBalance']);
  let openingBalance: ParsedOpeningBalance | null = null;
  if (!Object.hasOwn(body, 'openingBalance') || body['openingBalance'] === undefined) {
    pushField(state, 'openingBalance', 'REQUIRED', 'This field is required.');
  } else {
    const raw = body['openingBalance'];
    if (raw !== null) {
      openingBalance = parseOpeningBalanceValue(
        state,
        raw,
        'openingBalance',
        type,
        currency,
        decimalPlaces,
        timeZone,
      );
    }
  }
  finishIfInvalid(state);
  return { openingBalance };
}

export interface ParsedAccountsQuery {
  readonly status: AccountStatus | null;
}

export function parseAccountsQuery(query: unknown): ParsedAccountsQuery {
  const state = newState();
  if (!isPlainObject(query)) {
    pushField(state, 'query', 'INVALID_TYPE', 'Query parameters must be an object.');
    return finish(state);
  }
  rejectUnknownFields(state, query, ['status']);
  let status: AccountStatus | null = null;
  if (Object.hasOwn(query, 'status') && query['status'] !== undefined) {
    const raw = query['status'];
    if (typeof raw !== 'string') {
      pushField(state, 'status', 'INVALID_TYPE', 'This query parameter must be a string.');
    } else if (!(ACCOUNT_STATUSES as readonly string[]).includes(raw)) {
      pushField(state, 'status', 'INVALID_VALUE', 'Choose ACTIVE or ARCHIVED.');
    } else {
      status = raw as AccountStatus;
    }
  }
  finishIfInvalid(state);
  return { status };
}
