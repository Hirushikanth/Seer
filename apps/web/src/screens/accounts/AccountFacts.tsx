import { Fragment } from 'react';
import type { CurrencyItem, DateFormat, NumberFormat } from '../../lib/types';
import { accountDate, accountMoney } from './account-display';
import type { Account } from '../../lib/ledger-types';

export interface AccountFactsProps {
  readonly account: Account;
  readonly numberFormat: NumberFormat;
  readonly dateFormat: DateFormat;
  readonly currencyItems: readonly CurrencyItem[];
}

interface Fact {
  readonly label: string;
  readonly value: string;
}

// Shared definition list for account cards and the selected-account detail panel: current
// balance in the account's currency, reporting value when the API supplies one, bank
// withdrawal fee, and the card block (amount owed, optional limit/available credit, optional
// due day and its clamped next-due reminder).
export function AccountFacts({ account, numberFormat, dateFormat, currencyItems }: AccountFactsProps) {
  const facts: Fact[] = [
    {
      label: 'Current balance',
      value: accountMoney(account.balance, account.currency, numberFormat, currencyItems),
    },
  ];

  // Same-currency accounts report a value identical to the balance; only show the separate
  // reporting value when it adds information (a converted amount in another currency).
  if (account.reportingValue !== null && account.reportingValue.source !== 'SAME_CURRENCY') {
    facts.push({
      label: 'Reporting value',
      value: accountMoney(
        account.reportingValue.amount,
        account.reportingValue.currency,
        numberFormat,
        currencyItems,
      ),
    });
  }

  if (account.type === 'BANK' && account.withdrawalFee !== null) {
    facts.push({
      label: 'Withdrawal fee',
      value: accountMoney(account.withdrawalFee, account.currency, numberFormat, currencyItems),
    });
  }

  if (account.type === 'CARD' && account.card !== null) {
    const card = account.card;
    facts.push({
      label: 'Amount owed',
      value: accountMoney(card.amountOwed, account.currency, numberFormat, currencyItems),
    });
    if (card.creditLimit !== null) {
      facts.push({
        label: 'Credit limit',
        value: accountMoney(card.creditLimit, account.currency, numberFormat, currencyItems),
      });
    }
    if (card.creditLimit !== null && card.availableCredit !== null) {
      facts.push({
        label: 'Available credit',
        value: accountMoney(card.availableCredit, account.currency, numberFormat, currencyItems),
      });
    }
    if (card.dueDay !== null) {
      facts.push({ label: 'Due day', value: String(card.dueDay) });
    }
    if (card.nextDueDate !== null) {
      facts.push({ label: 'Next due date', value: accountDate(card.nextDueDate, dateFormat) });
    }
  }

  return (
    <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[minmax(0,10rem)_1fr]">
      {facts.map((fact) => (
        <Fragment key={fact.label}>
          <dt className="text-slate-600 dark:text-slate-400">{fact.label}</dt>
          <dd className="font-medium tabular-nums text-slate-900 dark:text-slate-100">
            {fact.value}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
