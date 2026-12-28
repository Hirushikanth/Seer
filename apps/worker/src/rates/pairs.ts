// Supported currencies and ordered pair policy for fetched exchange rates.
// The rate lookup contract (PRD FX-3, M2 RatesService) uses exact (base, quote) pairs
// with no inverse-pair fallback, so the fetch job stores all ordered distinct pairs.

export const SUPPORTED_CURRENCIES = [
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
] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export interface RatePair {
  readonly base: string;
  readonly quote: string;
}

// Source labels recorded on every fetched row (PRD FX-2/TRF-6, ADR-008):
// LKR pairs are pinned to the Central Bank of Sri Lanka, other pairs use Frankfurter's blend.
export const RATE_SOURCE_CBSL = 'CBSL';
export const RATE_SOURCE_FRANKFURTER = 'FRANKFURTER';
export type RateSource = typeof RATE_SOURCE_CBSL | typeof RATE_SOURCE_FRANKFURTER;

export const RATE_PROVIDER_ID = 'frankfurter';
export const CBSL_PROVIDER_PARAM = 'CBSL';

export function requiresCbslSource(base: string, quote: string): boolean {
  return base === 'LKR' || quote === 'LKR';
}

export function sourceForPair(base: string, quote: string): RateSource {
  return requiresCbslSource(base, quote) ? RATE_SOURCE_CBSL : RATE_SOURCE_FRANKFURTER;
}

// All 10 bases x 9 quotes = 90 ordered pairs.
export const ALL_RATE_PAIRS: readonly RatePair[] = Object.freeze(
  SUPPORTED_CURRENCIES.flatMap((base) =>
    SUPPORTED_CURRENCIES.filter((quote) => quote !== base).map((quote) => ({ base, quote })),
  ),
);
