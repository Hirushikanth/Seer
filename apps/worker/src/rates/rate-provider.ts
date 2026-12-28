// Replaceable rate-provider interface (ADR-008). Implementations receive only currency
// pairs and dates — never a user identifier — and return each rate with its source label.
// Per-pair failures are typed and returned alongside any successful rates so partial
// success can be stored without silently substituting another source.

import type { RatePair, RateSource } from './pairs.js';

export type RateFetchWindow =
  | { readonly kind: 'date'; readonly date: string }
  | { readonly kind: 'range'; readonly from: string; readonly to: string };

export interface RateProviderRequest {
  readonly pairs: readonly RatePair[];
  readonly window: RateFetchWindow;
}

export interface FetchedRate {
  readonly base: string;
  readonly quote: string;
  readonly rateDate: string;
  readonly rate: string;
  readonly source: RateSource;
}

export type RateProviderErrorCode =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'HTTP'
  | 'PARSE'
  | 'INVALID_RATE'
  | 'NO_DATA'
  | 'PINNED_SOURCE_UNAVAILABLE'
  | 'PROVIDER_FAILURE';

export class RateProviderError extends Error {
  readonly code: RateProviderErrorCode;
  readonly base: string;
  readonly quote: string;
  readonly window: RateFetchWindow;

  constructor(
    code: RateProviderErrorCode,
    message: string,
    pair: RatePair,
    window: RateFetchWindow,
  ) {
    super(`${code} ${pair.base}/${pair.quote}: ${message}`);
    this.name = 'RateProviderError';
    this.code = code;
    this.base = pair.base;
    this.quote = pair.quote;
    this.window = window;
  }
}

export interface RateProviderResult {
  readonly rates: readonly FetchedRate[];
  readonly errors: readonly RateProviderError[];
}

export interface RateProvider {
  readonly id: string;
  fetchRates(request: RateProviderRequest): Promise<RateProviderResult>;
}
