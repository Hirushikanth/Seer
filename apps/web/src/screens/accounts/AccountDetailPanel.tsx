import { Button, Link } from '../../components';
import type { CurrencyItem, DateFormat, NumberFormat } from '../../lib/types';
import { AccountFacts } from './AccountFacts';
import { AccountWarnings } from './AccountWarnings';
import { ACCOUNT_TYPE_LABELS } from './account-display';
import type { Account } from '../../lib/ledger-types';

export interface AccountDetailPanelProps {
  readonly account: Account;
  readonly numberFormat: NumberFormat;
  readonly dateFormat: DateFormat;
  readonly currencyItems: readonly CurrencyItem[];
  readonly onSetOpeningBalance: (account: Account) => void;
  readonly onRemoveOpeningBalance: (account: Account) => void;
}

const LINK_CLASSES =
  'rounded-md text-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400';

// Detail panel for the account selected through #/accounts?id=...: full facts, warnings and
// opening-balance management (set/correct through the correction flow, or remove). Opening
// balances are only editable while the account is active.
export function AccountDetailPanel({
  account,
  numberFormat,
  dateFormat,
  currencyItems,
  onSetOpeningBalance,
  onRemoveOpeningBalance,
}: AccountDetailPanelProps) {
  const archived = account.status === 'ARCHIVED';

  return (
    <section
      aria-labelledby="selected-account-heading"
      className="mb-6 rounded-xl border border-emerald-300 bg-white p-5 shadow-sm dark:border-emerald-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="selected-account-heading" className="text-lg font-semibold break-words">
            Account details: {account.name}
          </h2>
          <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
            {ACCOUNT_TYPE_LABELS[account.type]} · {account.currency} ·{' '}
            {archived ? 'Archived' : 'Active'}
          </p>
        </div>
        <Link to="/accounts" className={LINK_CLASSES}>
          Clear selection
        </Link>
      </div>

      {account.description !== null && account.description !== '' ? (
        <p className="mt-2 text-sm break-words text-slate-700 dark:text-slate-300">
          {account.description}
        </p>
      ) : null}

      <AccountFacts
        account={account}
        numberFormat={numberFormat}
        dateFormat={dateFormat}
        currencyItems={currencyItems}
      />
      <AccountWarnings account={account} numberFormat={numberFormat} currencyItems={currencyItems} />

      <section
        aria-labelledby="opening-balance-heading"
        className="mt-4 rounded-lg border border-slate-200 p-4 dark:border-slate-700"
      >
        <h3 id="opening-balance-heading" className="text-sm font-semibold">
          Opening balance
        </h3>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Saving an amount sets an opening balance, or corrects the existing one: Seer reverses
          the old opening balance and posts the new one together in one step, so the account never
          has two opening balances.
        </p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          For a cash, bank or e-wallet account, entering 0 creates no opening balance; if one
          already exists, saving 0 removes it. Removing an opening balance reverses the current one
          and leaves none.
        </p>
        {archived ? (
          <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-200">
            This account is archived. Unarchive it before changing its opening balance.
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onSetOpeningBalance(account);
              }}
            >
              Set or correct opening balance
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onRemoveOpeningBalance(account);
              }}
            >
              Remove opening balance
            </Button>
          </div>
        )}
      </section>
    </section>
  );
}
