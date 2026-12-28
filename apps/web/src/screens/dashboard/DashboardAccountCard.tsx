import { formatCurrencyMoney } from '../../lib/display';
import { formatDate } from '../../lib/format';
import type { CurrencyItem, DateFormat, NumberFormat } from '../../lib/types';
import type { Account } from '../../lib/ledger-types';
import { ACCOUNT_TYPE_LABELS } from '../accounts/account-display';

export interface DashboardAccountCardProps {
  readonly account: Account;
  readonly numberFormat: NumberFormat;
  readonly dateFormat: DateFormat;
  readonly currencyItems: readonly CurrencyItem[];
}

// Per-account balance in its own currency plus its reporting valuation where rates exist
// (FX-4): the valuation amount is shown with its rate date and source. When no valuation is
// available the balance is shown in its own currency only with a rate-missing note.
export function DashboardAccountCard({
  account,
  numberFormat,
  dateFormat,
  currencyItems,
}: DashboardAccountCardProps) {
  const titleId = `dashboard-account-${account.id}-title`;
  const balanceText = formatCurrencyMoney(
    account.balance,
    account.currency,
    numberFormat,
    currencyItems,
  );
  const valuation = account.reportingValue;

  return (
    <article
      aria-labelledby={titleId}
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={titleId} className="text-base font-semibold break-words">
            {account.name}
          </h3>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            {ACCOUNT_TYPE_LABELS[account.type]} · {account.currency}
            {account.status === 'ARCHIVED' ? ' · Archived' : ''}
          </p>
        </div>
      </div>

      <dl className="mt-3 space-y-2 text-sm">
        <div>
          <dt className="text-xs text-slate-600 dark:text-slate-400">Balance in {account.currency}</dt>
          <dd className="font-semibold tabular-nums">{balanceText}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-600 dark:text-slate-400">Reporting value</dt>
          {valuation !== null ? (
            <dd>
              <p className="font-semibold tabular-nums">
                {formatCurrencyMoney(valuation.amount, valuation.currency, numberFormat, currencyItems)}
              </p>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Rate {valuation.rate} · rate date {formatDate(valuation.rateDate, dateFormat)} ·
                source {valuation.source}
              </p>
            </dd>
          ) : (
            <dd className="text-xs text-amber-950 dark:text-amber-100">
              <span className="inline-block rounded-md border border-amber-400 bg-amber-50 px-2 py-1 dark:border-amber-600 dark:bg-amber-950">
                Rate missing — shown in {account.currency} only, not included in converted totals.
              </span>
            </dd>
          )}
        </div>
      </dl>
    </article>
  );
}
