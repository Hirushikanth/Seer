// Display-only helpers for the accounts screen. Money stays a decimal string end to end;
// formatting only groups separators and renders the user's scale/preferences.
import { formatDate, formatMoney } from '../../lib/format';
import { decimalPlacesFor } from '../../lib/meta';
import type { CurrencyItem, DateFormat, NumberFormat } from '../../lib/types';
import type { Account, AccountType, WarningCode } from '../../lib/ledger-types';

export const ACCOUNT_TYPES: readonly AccountType[] = ['CASH', 'BANK', 'EWALLET', 'CARD'];

export const ACCOUNT_TYPE_LABELS: Readonly<Record<AccountType, string>> = {
  CASH: 'Cash',
  BANK: 'Bank',
  EWALLET: 'E-wallet',
  CARD: 'Card',
};

export const OPENING_BALANCE_MIN_DATE = '2000-01-01';

export const DUE_DAY_OPTIONS: readonly { readonly value: string; readonly label: string }[] =
  Array.from({ length: 31 }, (_, index) => {
    const day = String(index + 1);
    return { value: day, label: day };
  });

export function codePointLength(value: string): number {
  return [...value].length;
}

/** True for decimal strings that equal zero, e.g. "0", "0.00", "-0", "-0.0". */
export function isZeroMoney(value: string): boolean {
  return /^-?0+(\.0+)?$/.test(value.trim());
}

/** True for a negative decimal string that is not zero (e.g. "-12.50"). */
export function isNegativeMoney(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('-') && !isZeroMoney(trimmed);
}

/** Formats a money string in its own currency using the user's number format preference. */
export function accountMoney(
  value: string,
  currency: string,
  numberFormat: NumberFormat,
  currencyItems: readonly CurrencyItem[],
): string {
  const decimalPlaces = decimalPlacesFor(currency, currencyItems);
  return formatMoney(
    value,
    numberFormat,
    decimalPlaces === null ? { currency } : { currency, decimalPlaces },
  );
}

export function accountDate(value: string, dateFormat: DateFormat): string {
  return formatDate(value, dateFormat);
}

export interface WarningCopy {
  readonly title: string;
  readonly body: string;
}

/** User-facing copy for the API's account warning codes (never matched by message text). */
export function warningCopy(
  code: WarningCode,
  account: Account,
  numberFormat: NumberFormat,
  currencyItems: readonly CurrencyItem[],
): WarningCopy {
  switch (code) {
    case 'NEGATIVE_BALANCE':
      return {
        title: 'Negative balance',
        body: 'This account has a negative balance. It reduces your net worth.',
      };
    case 'CARD_OVERPAID':
      return {
        title: 'Card overpaid',
        body: 'This card has a positive balance: payments or credits are more than the amount owed.',
      };
    case 'OVER_CREDIT_LIMIT': {
      const limit = account.card?.creditLimit ?? null;
      const body =
        limit === null
          ? 'The amount owed is above the credit limit.'
          : `The amount owed is above the credit limit of ${accountMoney(
              limit,
              account.currency,
              numberFormat,
              currencyItems,
            )}.`;
      return { title: 'Over credit limit', body };
    }
  }
}
