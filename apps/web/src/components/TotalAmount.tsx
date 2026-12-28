import { formatCurrencyMoney } from '../lib/display';
import type { NumberFormat, CurrencyItem } from '../lib/types';
import type { Total } from '../lib/ledger-types';
import { cx } from './field-utils';

export interface TotalAmountProps {
  readonly total: Total;
  readonly numberFormat: NumberFormat;
  readonly currencyItems: readonly CurrencyItem[];
  readonly className?: string | undefined;
}

const WARNING_CLASSES =
  'rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100';

// Renders a contract Total with the missing-rate presentation from PRD section 10:
// - with a converted amount: the amount, plus a "rate missing" warning and a separate list
//   of uncovered currencies when any could not be converted (never folded into the amount);
// - with amount null: never a combined total — each currency is shown separately with a
//   "rate missing" warning.
export function TotalAmount({ total, numberFormat, currencyItems, className }: TotalAmountProps) {
  if (total.amount === null) {
    if (total.uncovered.length === 0) {
      return (
        <p className={cx('text-sm text-slate-600 dark:text-slate-400', className)}>No amount.</p>
      );
    }
    return (
      <div className={className}>
        <div role="alert" className={WARNING_CLASSES}>
          <p className="font-semibold">Rate missing — no combined total</p>
          <p className="mt-1">
            No exchange rate is available to convert these amounts to {total.currency}, so they are
            shown separately by currency and never added together:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {total.uncovered.map((item, index) => (
              <li key={`${item.currency}-${String(index)}`} className="tabular-nums">
                {formatCurrencyMoney(item.amount, item.currency, numberFormat, currencyItems)}
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <p className="text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
        {formatCurrencyMoney(total.amount, total.currency, numberFormat, currencyItems)}
      </p>
      {total.uncovered.length > 0 ? (
        <div role="alert" className={cx('mt-2', WARNING_CLASSES)}>
          <p className="font-semibold">Rate missing — some amounts are not included</p>
          <p className="mt-1">
            These amounts could not be converted to {total.currency}, so they are not added to the
            converted subtotal above:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {total.uncovered.map((item, index) => (
              <li key={`${item.currency}-${String(index)}`} className="tabular-nums">
                {formatCurrencyMoney(item.amount, item.currency, numberFormat, currencyItems)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
