import { Button } from '../../components/Button';
import { Link } from '../../components/Router';
import { formatDate, formatMoney } from '../../lib/format';
import type { DateFormat, NumberFormat } from '../../lib/types';
import {
  TXN_TYPE_LABELS,
  accountPostings,
  categoryPostingIds,
  formatPostedDate,
  shortId,
} from './history-query';
import type { AccountDto, CategoryDto, TagDto, TransactionDto, TxnType } from '../../lib/ledger-types';

const LINK_CLASSES =
  'rounded-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400';

const ACTION_LINK_CLASSES =
  'inline-flex items-center justify-center rounded-lg border border-slate-500 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:border-slate-500 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-slate-900';

const TYPE_BADGE_CLASSES: Readonly<Record<TxnType, string>> = {
  OPENING_BALANCE:
    'border-slate-300 bg-slate-100 text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
  INCOME:
    'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100',
  EXPENSE:
    'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-100',
  TRANSFER:
    'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-100',
  REFUND:
    'border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-100',
  REVERSAL:
    'border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100',
};

function transactionLink(id: string): string {
  return `/history?transaction=${encodeURIComponent(id)}`;
}

export interface HistoryRowProps {
  readonly transaction: TransactionDto;
  readonly dateFormat: DateFormat;
  readonly numberFormat: NumberFormat;
  readonly accounts: ReadonlyMap<string, AccountDto>;
  readonly categories: ReadonlyMap<string, CategoryDto>;
  readonly tags: ReadonlyMap<string, TagDto>;
  readonly decimalPlacesFor: (currency: string) => number | null;
  /** When provided, eligible rows offer the "Reverse" action opening the confirm dialog. */
  readonly onReverse?: ((transaction: TransactionDto) => void) | undefined;
}

// One posted transaction row: effective + posting dates, type, payee/notes summary, per-currency
// account-posting amounts, tags, reversal/original/correction links and row actions.
export function HistoryRow({
  transaction,
  dateFormat,
  numberFormat,
  accounts,
  categories,
  tags,
  decimalPlacesFor,
  onReverse,
}: HistoryRowProps) {
  const postings = accountPostings(transaction);
  const categoryNames = categoryPostingIds(transaction).map(
    (id) => categories.get(id)?.name ?? `Category ${shortId(id)}`,
  );
  const tagNames = transaction.tagIds.map((id) => tags.get(id)?.name ?? `Tag ${shortId(id)}`);

  const canCorrectOrReverse =
    transaction.type !== 'REVERSAL' &&
    transaction.type !== 'OPENING_BALANCE' &&
    transaction.reversedById === null;
  const canRefund = transaction.type === 'EXPENSE' && transaction.reversedById === null;

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${TYPE_BADGE_CLASSES[transaction.type]}`}
            >
              {TXN_TYPE_LABELS[transaction.type]}
            </span>
            <span className="font-medium break-words text-slate-900 dark:text-slate-100">
              {transaction.payee ?? 'No payee'}
            </span>
          </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-600 dark:text-slate-400">
            <span>Effective {formatDate(transaction.date, dateFormat)}</span>
            <span>Posted {formatPostedDate(transaction.postedAt, dateFormat)}</span>
          </p>
        </div>
        <ul aria-label="Amounts" className="space-y-0.5 text-sm font-medium sm:text-right">
          {postings.map((posting, index) => {
            const decimalPlaces = decimalPlacesFor(posting.currency);
            const formatted = formatMoney(posting.amount, numberFormat, {
              currency: posting.currency,
              ...(decimalPlaces === null ? {} : { decimalPlaces }),
            });
            const account =
              posting.accountId === undefined ? undefined : accounts.get(posting.accountId);
            return (
              <li key={`${posting.accountId ?? 'account'}-${String(index)}`}>
                <span className="font-normal text-slate-600 dark:text-slate-400">
                  {account?.name ?? 'Account'}:{' '}
                </span>
                <span>{formatted}</span>
              </li>
            );
          })}
        </ul>
      </div>

      {transaction.notes !== null ? (
        <p className="mt-2 text-sm break-words whitespace-pre-line text-slate-700 dark:text-slate-300">
          {transaction.notes}
        </p>
      ) : null}

      {categoryNames.length > 0 ? (
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
          Categories: {categoryNames.join(', ')}
        </p>
      ) : null}

      {tagNames.length > 0 ? (
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
          Tags: {tagNames.join(', ')}
        </p>
      ) : null}

      {transaction.fx !== null ? (
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
          FX rate {transaction.fx.rate} on {formatDate(transaction.fx.rateDate, dateFormat)}
        </p>
      ) : null}

      {transaction.originalTransactionId !== null ||
      transaction.reversedById !== null ||
      transaction.correction !== null ? (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700 dark:text-slate-300">
          {transaction.originalTransactionId !== null ? (
            <span>
              Reversal of{' '}
              <Link to={transactionLink(transaction.originalTransactionId)} className={LINK_CLASSES}>
                original transaction {shortId(transaction.originalTransactionId)}
              </Link>
            </span>
          ) : null}
          {transaction.reversedById !== null ? (
            <span>
              Reversed by{' '}
              <Link to={transactionLink(transaction.reversedById)} className={LINK_CLASSES}>
                reversal {shortId(transaction.reversedById)}
              </Link>
            </span>
          ) : null}
          {transaction.correction !== null ? (
            <span>
              Correction{' '}
              {transaction.correction.role === 'REVERSAL' ? 'reversal' : 'replacement'}{' '}
              <Link to={transactionLink(transaction.correction.id)} className={LINK_CLASSES}>
                correction {shortId(transaction.correction.id)}
              </Link>
            </span>
          ) : null}
        </div>
      ) : null}

      {canCorrectOrReverse || canRefund ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {canCorrectOrReverse ? (
            <Link
              to={`/entry?correct=${transaction.id}`}
              aria-label={`Correct transaction ${shortId(transaction.id)}`}
              className={ACTION_LINK_CLASSES}
            >
              Correct
            </Link>
          ) : null}
          {canRefund ? (
            <Link
              to={`/entry?type=refund&original=${transaction.id}`}
              aria-label={`Refund transaction ${shortId(transaction.id)}`}
              className={ACTION_LINK_CLASSES}
            >
              Refund
            </Link>
          ) : null}
          {canCorrectOrReverse && onReverse !== undefined ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onReverse(transaction)}
              aria-label={`Reverse transaction ${shortId(transaction.id)}`}
            >
              Reverse
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
