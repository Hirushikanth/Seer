import type { Currency } from '../auth/auth.types.js';

export interface CurrencyItem {
  code: Currency;
  decimalPlaces: number;
}

export interface CurrencyList {
  items: CurrencyItem[];
}

// Contract section 8 CurrencyList: exactly the 10 supported currencies. The order follows the
// contract's Currency union / seed order (LKR first as the default reporting currency).
export const SUPPORTED_CURRENCY_ORDER: readonly Currency[] = [
  'LKR',
  'USD',
  'EUR',
  'GBP',
  'INR',
  'AUD',
  'JPY',
  'SGD',
  'AED',
  'CAD',
];
