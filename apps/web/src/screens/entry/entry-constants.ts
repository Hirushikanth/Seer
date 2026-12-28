// Entry-screen runtime constants and label maps (types live in ../../lib/ledger-types).
// Mirrors apps/api/src/common/entry-limits.ts and docs/planning/07-API-Contract.md section 1.
import type { EntryType, WarningCode } from '../../lib/ledger-types';

/** Mirrors apps/api/src/common/entry-limits.ts. */
export const MAX_TAGS_PER_ENTRY = 20;
/** Contract section 1: transaction dates range from 2000-01-01 to the user's local today. */
export const MIN_ENTRY_DATE = '2000-01-01';
export const PAYEE_MAX_LENGTH = 120;
export const NOTES_MAX_LENGTH = 1000;

export function isEntryType(value: unknown): value is EntryType {
  return (
    value === 'INCOME' || value === 'EXPENSE' || value === 'TRANSFER' || value === 'REFUND'
  );
}

export const ENTRY_TYPE_LABELS: Readonly<Record<EntryType, string>> = {
  INCOME: 'Income',
  EXPENSE: 'Expense',
  TRANSFER: 'Transfer',
  REFUND: 'Refund',
};

export const WARNING_MESSAGES: Readonly<Record<WarningCode, string>> = {
  NEGATIVE_BALANCE: 'An account balance is now negative.',
  CARD_OVERPAID: 'A card account is now overpaid.',
  OVER_CREDIT_LIMIT: 'A card account is now over its credit limit.',
};
