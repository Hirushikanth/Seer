// Request payload builders for account create (POST /accounts) and edit (PATCH
// /accounts/{id}). Optional fields are omitted rather than sent as null/empty so the payload
// matches the contract DTO exactly (unknown or wrong-for-type fields are 422).
import type {
  Account,
  AccountCreateBody,
  AccountType,
  AccountUpdateBody,
  OpeningBalanceInput,
} from '../../lib/ledger-types';

export interface AccountFormValues {
  readonly name: string;
  readonly type: AccountType;
  readonly currency: string;
  readonly description: string;
  readonly withdrawalFee: string;
  readonly creditLimit: string;
  readonly dueDay: string;
  readonly openingAmount: string;
  readonly openingDate: string;
}

export function buildAccountCreateBody(
  values: AccountFormValues,
  openingBalance: OpeningBalanceInput | undefined,
): AccountCreateBody {
  const body: {
    name: string;
    type: AccountType;
    currency: AccountCreateBody['currency'];
    description?: string;
    openingBalance?: OpeningBalanceInput;
    withdrawalFee?: string;
    creditLimit?: string;
    dueDay?: number;
  } = {
    name: values.name,
    type: values.type,
    currency: values.currency as AccountCreateBody['currency'],
  };
  if (values.description !== '') body.description = values.description;
  if (values.type === 'BANK' && values.withdrawalFee !== '') {
    body.withdrawalFee = values.withdrawalFee;
  }
  if (values.type === 'CARD') {
    if (values.creditLimit !== '') body.creditLimit = values.creditLimit;
    if (values.dueDay !== '') body.dueDay = Number(values.dueDay);
  }
  if (openingBalance !== undefined) body.openingBalance = openingBalance;
  return body;
}

/**
 * PATCH sends only the editable fields for the account's fixed type: type and currency are
 * never included (the API rejects them as unknown fields). Clearing description, credit
 * limit or due day sends an explicit null; a blank bank withdrawal fee is rejected earlier
 * by form validation so it is only sent when present.
 */
export function buildAccountUpdateBody(account: Account, values: AccountFormValues): AccountUpdateBody {
  const body: {
    name: string;
    description: string | null;
    withdrawalFee?: string;
    creditLimit?: string | null;
    dueDay?: number | null;
  } = {
    name: values.name,
    description: values.description === '' ? null : values.description,
  };
  if (account.type === 'BANK') body.withdrawalFee = values.withdrawalFee;
  if (account.type === 'CARD') {
    body.creditLimit = values.creditLimit === '' ? null : values.creditLimit;
    body.dueDay = values.dueDay === '' ? null : Number(values.dueDay);
  }
  return body;
}

export function buildOpeningBalanceBody(
  type: AccountType,
  date: string,
  amount: string,
): { readonly openingBalance: OpeningBalanceInput } {
  return {
    openingBalance:
      type === 'CARD'
        ? { date, amountOwed: amount }
        : { date, amount },
  };
}
