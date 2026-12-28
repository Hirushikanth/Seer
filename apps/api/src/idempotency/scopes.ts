// Server-owned idempotency scope registry: the 28 starred operations in
// docs/planning/07-API-Contract.md section 5. Never accept a client-supplied scope.
export const IDEMPOTENCY_SCOPES = {
  ACCOUNTS_CREATE: 'accounts.create',
  ACCOUNTS_UPDATE: 'accounts.update',
  ACCOUNTS_DELETE: 'accounts.delete',
  ACCOUNTS_ARCHIVE: 'accounts.archive',
  ACCOUNTS_UNARCHIVE: 'accounts.unarchive',
  ACCOUNTS_OPENING_BALANCE_UPDATE: 'accounts.opening_balance.update',
  CATEGORIES_CREATE: 'categories.create',
  CATEGORIES_UPDATE: 'categories.update',
  CATEGORIES_DELETE: 'categories.delete',
  CATEGORIES_ARCHIVE: 'categories.archive',
  CATEGORIES_UNARCHIVE: 'categories.unarchive',
  TAGS_CREATE: 'tags.create',
  TAGS_UPDATE: 'tags.update',
  TAGS_DELETE: 'tags.delete',
  TAGS_ARCHIVE: 'tags.archive',
  TAGS_UNARCHIVE: 'tags.unarchive',
  TRANSACTION_DRAFTS_CREATE: 'transaction_drafts.create',
  TRANSACTION_DRAFTS_REPLACE: 'transaction_drafts.replace',
  TRANSACTION_DRAFTS_DELETE: 'transaction_drafts.delete',
  TRANSACTION_DRAFTS_POST: 'transaction_drafts.post',
  TRANSACTIONS_CREATE: 'transactions.create',
  TRANSACTIONS_REVERSE: 'transactions.reverse',
  TRANSACTIONS_CORRECT: 'transactions.correct',
  BUDGETS_CREATE: 'budgets.create',
  BUDGETS_UPDATE: 'budgets.update',
  BUDGETS_DELETE: 'budgets.delete',
  RATES_MANUAL_CREATE: 'rates.manual.create',
  RATES_MANUAL_DELETE: 'rates.manual.delete',
} as const;

export type IdempotencyScope = (typeof IDEMPOTENCY_SCOPES)[keyof typeof IDEMPOTENCY_SCOPES];

export const ALL_IDEMPOTENCY_SCOPES: readonly IdempotencyScope[] = Object.freeze(
  Object.values(IDEMPOTENCY_SCOPES),
);

const SCOPE_SET: ReadonlySet<string> = new Set(ALL_IDEMPOTENCY_SCOPES);

export function isIdempotencyScope(value: string): value is IdempotencyScope {
  return SCOPE_SET.has(value);
}

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotency-Replayed';
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
// Keeps compatibility with the schema's idempotency_keys.key length check (1..200).
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
export const IDEMPOTENCY_TTL_DAYS = 7;
