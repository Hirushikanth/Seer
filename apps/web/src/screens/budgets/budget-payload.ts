// Pure month, payload, error and presentation helpers for the budgets screen.
// Money stays decimal strings; the only numeric conversion here is a clamped percentage
// for aria-valuenow and the display-only progress segments (never a payload value).
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';
import { formatMoney, isValidIsoDate, todayIsoDate } from '../../lib/format';
import type { CurrencyItem, NumberFormat } from '../../lib/types';
import type { Budget, BudgetCreate, BudgetUpdate, Category } from '../../lib/ledger-types';

export const OVERALL_CATEGORY_LABEL = 'Overall budget';
export const MONTH_INPUT_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const MONTH_VALUE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-01$/;

export type MonthParseResult =
  | { readonly ok: true; readonly month: string }
  | { readonly ok: false; readonly message: string };

/** First day of the current calendar month in the user's time zone (matches API default). */
export function currentBudgetMonth(timeZone: string, now: Date = new Date()): string {
  return `${todayIsoDate(timeZone, now).slice(0, 7)}-01`;
}

/** True when value is a real YYYY-MM-01 month value accepted by GET/POST /budgets. */
export function isBudgetMonthValue(value: string): boolean {
  return MONTH_VALUE_PATTERN.test(value) && isValidIsoDate(value);
}

/** Converts the YYYY-MM input value to the API's YYYY-MM-01 month or a friendly error. */
export function parseMonthInput(input: string): MonthParseResult {
  if (!MONTH_INPUT_PATTERN.test(input)) {
    return { ok: false, message: 'Enter a month as YYYY-MM.' };
  }
  const month = `${input}-01`;
  if (!isValidIsoDate(month)) return { ok: false, message: 'Enter a real month as YYYY-MM.' };
  return { ok: true, month };
}

/** YYYY-MM-01 -> YYYY-MM for the month input control. */
export function monthInputFromValue(month: string): string {
  return month.slice(0, 7);
}

/** Display label such as "December 2026" for a YYYY-MM-01 value (UTC, deterministic). */
export function monthLabel(month: string): string {
  if (!isBudgetMonthValue(month)) return month;
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5, 7)) - 1;
  const date = new Date(Date.UTC(year, monthIndex, 1));
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function budgetCategoryLabel(
  budget: Pick<Budget, 'categoryId'>,
  categoriesById: ReadonlyMap<string, Category>,
): string {
  if (budget.categoryId === null) return OVERALL_CATEGORY_LABEL;
  return categoriesById.get(budget.categoryId)?.name ?? 'Unknown category';
}

export function isArchivedCategoryBudget(
  categoryId: string | null,
  categoriesById: ReadonlyMap<string, Category>,
): boolean {
  if (categoryId === null) return false;
  const category = categoriesById.get(categoryId);
  return category !== undefined && category.archivedAt !== null;
}

export interface CategoryOption {
  readonly value: string;
  readonly label: string;
}

/** Overall budget plus active EXPENSE categories (built-in and custom); income excluded. */
export function expenseCategoryOptions(categories: readonly Category[]): CategoryOption[] {
  const activeExpense = categories
    .filter((category) => category.archivedAt === null && category.kind === 'EXPENSE')
    .map((category) => ({
      value: category.id,
      label: category.builtIn ? `${category.name} (built-in)` : category.name,
    }));
  return [{ value: '', label: OVERALL_CATEGORY_LABEL }, ...activeExpense];
}

export interface BudgetFormValues {
  /** YYYY-MM as typed in the month field. */
  readonly monthInput: string;
  /** "" = overall budget; otherwise an active EXPENSE category id. */
  readonly categoryId: string;
  readonly limit: string;
  readonly currency: string;
}

/** Exact POST /budgets payload (BudgetCreate): month YYYY-MM-01, categoryId null for overall. */
export function buildBudgetCreateBody(values: BudgetFormValues): BudgetCreate {
  const month = `${values.monthInput}-01`;
  return {
    month,
    categoryId: values.categoryId === '' ? null : values.categoryId,
    limit: values.limit,
    currency: values.currency as NonNullable<BudgetCreate['currency']>,
  };
}

/** Exact PATCH /budgets/{id} payload: only changed limit/currency; category/month immutable. */
export function buildBudgetUpdateBody(
  original: Pick<Budget, 'limit' | 'currency'>,
  values: Pick<BudgetFormValues, 'limit' | 'currency'>,
): BudgetUpdate {
  const body: { limit?: string; currency?: NonNullable<BudgetUpdate['currency']> } = {};
  if (values.limit !== original.limit) body.limit = values.limit;
  if (values.currency !== original.currency) {
    body.currency = values.currency as NonNullable<BudgetUpdate['currency']>;
  }
  return body;
}

export const BUDGET_FIELD_PATHS: Readonly<Record<string, string>> = {
  month: 'month',
  categoryId: 'category',
  limit: 'limit',
  currency: 'currency',
};

export type BudgetErrorContext = 'create' | 'edit' | 'delete';

export function budgetErrorText(error: unknown, context: BudgetErrorContext): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    switch (error.code) {
      case 'BUDGET_EXISTS':
        return 'A budget already exists for this category and month. Edit the existing budget instead.';
      case 'CATEGORY_ARCHIVED':
        if (context === 'edit') {
          return 'This budget’s category is archived, so the budget is read-only. Delete the budget if you no longer need it.';
        }
        return 'That category is archived. Choose an active expense category.';
      case 'CATEGORY_KIND_MISMATCH':
        return 'Budgets can only be set for expense categories.';
      case 'NOT_FOUND':
        if (context === 'create') {
          return 'That category was not found. Choose an active expense category.';
        }
        return 'This budget no longer exists. Refresh the budget list and try again.';
      default:
        break;
    }
  }
  return apiErrorMessage(error);
}

export interface FieldErrorCollection {
  readonly mapped: Readonly<Record<string, string>>;
  readonly hasUnmapped: boolean;
}

export function collectBudgetFieldErrors(
  error: unknown,
  paths: Readonly<Record<string, string>> = BUDGET_FIELD_PATHS,
): FieldErrorCollection {
  if (!isApiError(error)) return { mapped: {}, hasUnmapped: true };
  const mapped: Record<string, string> = {};
  let hasUnmapped = false;
  for (const field of error.fields) {
    const localKey = paths[field.path];
    if (localKey === undefined) {
      hasUnmapped = true;
      continue;
    }
    if (mapped[localKey] === undefined) mapped[localKey] = field.message;
  }
  return { mapped, hasUnmapped };
}

/** Network failures and 5xx outcomes can retry with the same Idempotency-Key. */
export function isRetryableWithSameKey(error: unknown): boolean {
  return isApiError(error) && (error.status === 0 || error.status >= 500);
}

// Fraction digits of a decimal string (display fallback when a currency is unknown locally).
export function decimalPlacesFromValue(value: string): number {
  const dot = value.indexOf('.');
  return dot < 0 ? 0 : value.length - dot - 1;
}

export function budgetDecimals(
  currency: string,
  currencyItems: readonly CurrencyItem[],
  fallbackValue: string,
): number {
  return currencyItems.find((item) => item.code === currency)?.decimalPlaces ?? decimalPlacesFromValue(fallbackValue);
}

export function formatBudgetMoney(
  value: string,
  currency: string,
  numberFormat: NumberFormat,
  currencyItems: readonly CurrencyItem[],
): string {
  return formatMoney(value, numberFormat, {
    currency,
    decimalPlaces: budgetDecimals(currency, currencyItems, value),
  });
}

// Compares two decimal strings without floating point (used only to distinguish "limit
// reached" from "over limit" at the exact limit; percentages are not sent anywhere).
export function compareDecimalStrings(a: string, b: string): -1 | 0 | 1 {
  const parse = (value: string): { negative: boolean; integer: string; fraction: string } | null => {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
    if (match === null) return null;
    return {
      negative: match[1] === '-',
      integer: match[2] ?? '0',
      fraction: match[3] ?? '',
    };
  };
  const left = parse(a);
  const right = parse(b);
  if (left === null || right === null) return a.localeCompare(b) as -1 | 0 | 1;
  const isZero = (part: { negative: boolean; integer: string; fraction: string }): boolean =>
    /^0+$/.test(part.integer) && /^0*$/.test(part.fraction);
  if (isZero(left) && isZero(right)) return 0;
  if (left.negative !== right.negative) return left.negative ? -1 : 1;
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const leftDigits = BigInt(left.integer + left.fraction.padEnd(scale, '0'));
  const rightDigits = BigInt(right.integer + right.fraction.padEnd(scale, '0'));
  const magnitude = leftDigits === rightDigits ? 0 : leftDigits < rightDigits ? -1 : 1;
  return left.negative ? (magnitude === 0 ? 0 : (( -magnitude) as -1 | 1)) : magnitude;
}

export function isLimitReached(budget: Pick<Budget, 'state' | 'spent' | 'limit'>): boolean {
  return budget.state === 'OVER' && compareDecimalStrings(budget.spent, budget.limit) === 0;
}

/** Clamped 0..100 percentage for aria-valuenow / segmented bar (display only). */
export function progressPercentValue(percentUsed: string): number {
  if (!/^\d+(?:\.\d+)?$/.test(percentUsed)) return 0;
  const whole = percentUsed.split('.')[0] ?? '0';
  const value = Number(whole);
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export function progressSegments(percentUsed: string): number {
  const value = progressPercentValue(percentUsed);
  if (value <= 0) return 0;
  return Math.min(10, Math.ceil(value / 10));
}

export function budgetStateDescription(budget: Pick<Budget, 'state' | 'spent' | 'limit'>): string {
  switch (budget.state) {
    case 'OVER':
      return isLimitReached(budget) ? 'Limit reached' : 'Over limit';
    case 'NEAR':
      return 'Near limit';
    default:
      return 'Within budget';
  }
}
