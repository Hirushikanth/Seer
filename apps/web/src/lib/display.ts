// Display-only money formatting helper shared by dashboard, reports and rate disclosures.
// Values stay decimal strings end to end; nothing here converts money to a JavaScript number.
import { formatMoney } from './format';
import type { CurrencyItem, NumberFormat } from './types';

// Groups a decimal money string in its currency using the API's decimal places when known,
// falling back to the string's own fractional digits when the currency catalogue lacks it.
export function formatCurrencyMoney(
  value: string,
  currency: string,
  numberFormat: NumberFormat,
  currencyItems: readonly CurrencyItem[],
): string {
  const decimalPlaces = currencyItems.find((item) => item.code === currency)?.decimalPlaces ?? null;
  return formatMoney(
    value,
    numberFormat,
    decimalPlaces === null ? { currency } : { currency, decimalPlaces },
  );
}
