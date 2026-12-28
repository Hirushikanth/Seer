import { Button, Link, cx } from '../../components';
import type { CurrencyItem, DateFormat, NumberFormat } from '../../lib/types';
import { AccountFacts } from './AccountFacts';
import { AccountWarnings } from './AccountWarnings';
import { ACCOUNT_TYPE_LABELS } from './account-display';
import type { Account } from '../../lib/ledger-types';

export interface AccountCardProps {
  readonly account: Account;
  readonly numberFormat: NumberFormat;
  readonly dateFormat: DateFormat;
  readonly currencyItems: readonly CurrencyItem[];
  readonly selected: boolean;
  readonly onEdit: (account: Account) => void;
  readonly onArchive: (account: Account) => void;
  readonly onUnarchive: (account: Account) => void;
  readonly onDelete: (account: Account) => void;
}

const LINK_CLASSES =
  'rounded-md text-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400';

// One account in the list: name, type, currency, status badge, description, balance and
// type-specific facts, warnings, and quick actions. Archived accounts render muted with a
// dashed border; the selected account (from #/accounts?id=...) gets a visible ring.
export function AccountCard({
  account,
  numberFormat,
  dateFormat,
  currencyItems,
  selected,
  onEdit,
  onArchive,
  onUnarchive,
  onDelete,
}: AccountCardProps) {
  const nameId = `account-${account.id}-name`;
  const archived = account.status === 'ARCHIVED';

  return (
    <article
      aria-labelledby={nameId}
      className={cx(
        'rounded-xl border bg-white p-4 shadow-sm dark:bg-slate-900',
        archived
          ? 'border-dashed border-slate-300 dark:border-slate-700'
          : 'border-slate-200 dark:border-slate-800',
        selected ? 'ring-2 ring-emerald-600 dark:ring-emerald-400' : false,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3
            id={nameId}
            className="text-base font-semibold break-words text-slate-900 dark:text-slate-100"
          >
            {account.name}
          </h3>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            {ACCOUNT_TYPE_LABELS[account.type]} · {account.currency}
          </p>
        </div>
        <span
          className={cx(
            'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
            archived
              ? 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
              : 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100',
          )}
        >
          {archived ? 'Archived' : 'Active'}
        </span>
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

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Link
          to={`/accounts?id=${encodeURIComponent(account.id)}`}
          aria-label={`Details for ${account.name}`}
          className={cx(LINK_CLASSES, 'mr-auto')}
        >
          Details
        </Link>
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Edit for ${account.name}`}
          onClick={() => {
            onEdit(account);
          }}
        >
          Edit
        </Button>
        {archived ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Unarchive for ${account.name}`}
            onClick={() => {
              onUnarchive(account);
            }}
          >
            Unarchive
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Archive for ${account.name}`}
            onClick={() => {
              onArchive(account);
            }}
          >
            Archive
          </Button>
        )}
        <Button
          variant="danger"
          size="sm"
          aria-label={`Delete for ${account.name}`}
          onClick={() => {
            onDelete(account);
          }}
        >
          Delete
        </Button>
      </div>
    </article>
  );
}
