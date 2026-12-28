import { formatDate } from '../lib/format';
import type { DateFormat } from '../lib/types';
import type { Rate } from '../lib/ledger-types';
import { cx } from './field-utils';

export interface RateDisclosureProps {
  readonly rates: readonly Rate[];
  readonly dateFormat?: DateFormat | undefined;
  readonly className?: string | undefined;
}

function uniqueRates(rates: readonly Rate[]): readonly Rate[] {
  const seen = new Set<string>();
  const result: Rate[] = [];
  for (const rate of rates) {
    if (seen.has(rate.id)) continue;
    seen.add(rate.id);
    result.push(rate);
  }
  return result;
}

// Collapsible FX-7 disclosure of every exchange-rate row used for a figure: pair, rate,
// rate date and source stay visible so estimates are traceable.
export function RateDisclosure({ rates, dateFormat = 'YYYY-MM-DD', className }: RateDisclosureProps) {
  const unique = uniqueRates(rates);
  if (unique.length === 0) {
    return (
      <p className={cx('text-sm text-slate-600 dark:text-slate-400', className)}>
        No exchange rates were used in these figures.
      </p>
    );
  }
  return (
    <details
      className={cx(
        'rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900',
        className,
      )}
    >
      <summary className="cursor-pointer rounded-sm font-medium text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-slate-100 dark:focus-visible:ring-emerald-400">
        Rates used ({String(unique.length)})
      </summary>
      <ul className="mt-2 space-y-1 text-slate-700 dark:text-slate-300">
        {unique.map((rate) => (
          <li key={rate.id} className="tabular-nums">
            {rate.base} → {rate.quote} · rate {rate.rate} · {formatDate(rate.date, dateFormat)} ·{' '}
            {rate.source}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
        Each conversion keeps its rate date and source. Estimates never change posted amounts.
      </p>
    </details>
  );
}
