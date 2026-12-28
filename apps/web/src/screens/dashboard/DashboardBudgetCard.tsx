import { cx } from '../../components';
import { formatCurrencyMoney } from '../../lib/display';
import { formatDate } from '../../lib/format';
import type { CurrencyItem, DateFormat, NumberFormat } from '../../lib/types';
import type { Budget, BudgetState, Category } from '../../lib/ledger-types';
import {
  OVERALL_CATEGORY_LABEL,
  budgetStateDescription,
  progressPercentValue,
  progressSegments,
} from '../budgets/budget-payload';

export interface DashboardBudgetCardProps {
  readonly budget: Budget;
  readonly category: Category | undefined;
  readonly numberFormat: NumberFormat;
  readonly dateFormat: DateFormat;
  readonly currencyItems: readonly CurrencyItem[];
}

const STATE_BADGE_CLASSES: Record<BudgetState, string> = {
  OK: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100',
  NEAR: 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100',
  OVER: 'border-red-300 bg-red-50 text-red-950 dark:border-red-700 dark:bg-red-950 dark:text-red-100',
};

const SEGMENT_FILL_CLASSES: Record<BudgetState, string> = {
  OK: 'bg-emerald-600 dark:bg-emerald-500',
  NEAR: 'bg-amber-500 dark:bg-amber-400',
  OVER: 'bg-red-600 dark:bg-red-500',
};

const SEGMENT_EMPTY_CLASSES = 'bg-slate-200 dark:bg-slate-700';

// Read-only dashboard budget card: reuses the budgets screen's progressbar aria contract
// (aria-valuemin/max/now/valuetext, persistent state label with "limit reached" at exactly the
// limit), lists uncovered spending separately with a rate-missing warning, and shows the
// FX-8 limitConversion valuation with its rate date and source when present.
export function DashboardBudgetCard({
  budget,
  category,
  numberFormat,
  dateFormat,
  currencyItems,
}: DashboardBudgetCardProps) {
  const label =
    budget.categoryId === null ? OVERALL_CATEGORY_LABEL : (category?.name ?? 'Unknown category');
  const titleId = `dashboard-budget-${budget.id}-title`;
  const percent = progressPercentValue(budget.percentUsed);
  const segments = progressSegments(budget.percentUsed);
  const stateDescription = budgetStateDescription(budget);
  const limitText = formatCurrencyMoney(budget.limit, budget.currency, numberFormat, currencyItems);
  const spentText = formatCurrencyMoney(budget.spent, budget.currency, numberFormat, currencyItems);
  const conversion = budget.limitConversion;

  return (
    <article
      aria-labelledby={titleId}
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={titleId} className="text-base font-semibold break-words">
            {label}
          </h3>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            {budget.categoryId === null ? 'Overall monthly budget' : 'Category budget'} ·{' '}
            {budget.currency}
          </p>
        </div>
        <span
          className={cx(
            'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
            STATE_BADGE_CLASSES[budget.state],
          )}
        >
          {budget.state}
        </span>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className="text-xs text-slate-600 dark:text-slate-400">Limit</dt>
          <dd className="font-semibold tabular-nums">{limitText}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-600 dark:text-slate-400">Spent</dt>
          <dd className="font-semibold tabular-nums">{spentText}</dd>
        </div>
      </dl>

      {conversion !== null ? (
        <p className="mt-2 text-xs text-slate-700 dark:text-slate-300">
          Converted limit:{' '}
          <span className="font-medium tabular-nums">
            {formatCurrencyMoney(conversion.amount, conversion.currency, numberFormat, currencyItems)}
          </span>{' '}
          at rate {conversion.rate} · rate date {formatDate(conversion.rateDate, dateFormat)} · source{' '}
          {conversion.source}
        </p>
      ) : null}

      <div
        role="progressbar"
        aria-label={`${label} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${budget.percentUsed}% used, ${budget.state} (${stateDescription})`}
        className="mt-3 flex gap-1"
      >
        {Array.from({ length: 10 }, (_, index) => (
          <span
            key={index}
            aria-hidden="true"
            className={cx(
              'h-2 flex-1 rounded-sm',
              index < segments ? SEGMENT_FILL_CLASSES[budget.state] : SEGMENT_EMPTY_CLASSES,
            )}
          />
        ))}
      </div>
      <p className="mt-1.5 text-sm text-slate-700 dark:text-slate-300">
        <span className="font-medium tabular-nums">{budget.percentUsed}%</span> used ·{' '}
        {stateDescription}
      </p>

      {budget.uncovered.length > 0 ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100"
        >
          <p className="font-semibold">Rate missing — some spending is not included</p>
          <p className="mt-1">
            These amounts could not be converted to {budget.currency}, so they are not added to the
            spent total above:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {budget.uncovered.map((item) => (
              <li key={item.currency} className="tabular-nums">
                {formatCurrencyMoney(item.amount, item.currency, numberFormat, currencyItems)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}
