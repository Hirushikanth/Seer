// Frankfurter v2 client behind the RateProvider interface (ADR-008, PRD FX-2).
//
// Documented v2 shape: GET {baseUrl}/rates?base=..&quotes=..[&date=..|&from=..&to=..]
// with `providers=CBSL` selecting the Central Bank of Sri Lanka series. There is no
// separate `source` query parameter in v2; `providers` is its documented source filter.
// LKR-pinned pairs are requested only with `providers=CBSL` and fail without fallback.

import { isIsoDate } from './dates.js';
import {
  CBSL_PROVIDER_PARAM,
  RATE_PROVIDER_ID,
  RATE_SOURCE_CBSL,
  sourceForPair,
  type RatePair,
  type RateSource,
} from './pairs.js';
import {
  RateProviderError,
  type FetchedRate,
  type RateFetchWindow,
  type RateProvider,
  type RateProviderRequest,
  type RateProviderResult,
} from './rate-provider.js';

export const DEFAULT_RATE_PROVIDER_BASE_URL = 'https://api.frankfurter.dev/v2';
export const DEFAULT_RATE_PROVIDER_TIMEOUT_MS = 10_000;

export interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<FetchResponseLike>;

export interface FrankfurterProviderOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: FetchLike;
}

interface RequestGroup {
  readonly base: string;
  readonly source: RateSource;
  readonly pinned: boolean;
  readonly quotes: string[];
  readonly pairs: RatePair[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expandExponential(value: string): string {
  if (!/[eE]/.test(value)) return value;
  const match = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(value);
  if (!match) return value;
  const intPart = match[1] ?? '';
  const fracPart = match[2] ?? '';
  const exponent = Number(match[3]);
  const digits = intPart + fracPart;
  const pointPosition = intPart.length + exponent;
  if (pointPosition <= 0) return `0.${'0'.repeat(-pointPosition)}${digits}`;
  if (pointPosition >= digits.length) return `${digits}${'0'.repeat(pointPosition - digits.length)}`;
  return `${digits.slice(0, pointPosition)}.${digits.slice(pointPosition)}`;
}

function normalizeRate(value: unknown): { ok: true; value: string } | { ok: false; message: string } {
  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return { ok: false, message: 'rate must be positive' };
    raw = expandExponential(String(value));
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else {
    return { ok: false, message: 'rate is not a number' };
  }
  if (!/^\d+(?:\.\d+)?$/.test(raw) && !/[eE]/.test(raw)) {
    return { ok: false, message: `rate is not a plain positive decimal: ${raw.slice(0, 40)}` };
  }
  const expanded = expandExponential(raw.toLowerCase());
  if (!/^\d+(?:\.\d+)?$/.test(expanded)) return { ok: false, message: 'rate is not a positive decimal' };
  const numeric = Number(expanded);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric >= 1_000_000_000_000_000) {
    return { ok: false, message: 'rate is outside allowed positive bounds' };
  }
  const [, fraction = ''] = expanded.split('.');
  if (fraction.length > 10) return { ok: false, message: 'rate has more than 10 decimal places' };
  return { ok: true, value: expanded };
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || (error.name === 'AbortError' && /timed? ?out/i.test(error.message)))
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export class FrankfurterRateProvider implements RateProvider {
  readonly id = RATE_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: FrankfurterProviderOptions = {}) {
    const baseUrl = options.baseUrl ?? DEFAULT_RATE_PROVIDER_BASE_URL;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_RATE_PROVIDER_TIMEOUT_MS;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new Error('rate provider timeoutMs must be a positive integer');
    }
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  }

  async fetchRates(request: RateProviderRequest): Promise<RateProviderResult> {
    const rates: FetchedRate[] = [];
    const errors: RateProviderError[] = [];
    const groups = new Map<string, RequestGroup>();

    for (const rawPair of request.pairs) {
      const base = rawPair.base.trim().toUpperCase();
      const quote = rawPair.quote.trim().toUpperCase();
      if (base === quote || !/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote)) {
        errors.push(
          new RateProviderError(
            'PARSE',
            'pair must be two distinct three-letter currency codes',
            { base, quote },
            request.window,
          ),
        );
        continue;
      }
      const source = sourceForPair(base, quote);
      const pinned = source === RATE_SOURCE_CBSL;
      const key = `${base}|${source}`;
      let group = groups.get(key);
      if (!group) {
        group = { base, source, pinned, quotes: [], pairs: [] };
        groups.set(key, group);
      }
      if (!group.quotes.includes(quote)) group.quotes.push(quote);
      group.pairs.push({ base, quote });
    }

    for (const group of groups.values()) {
      await this.fetchGroup(group, request.window, rates, errors);
    }

    return { rates, errors };
  }

  private async fetchGroup(
    group: RequestGroup,
    window: RateFetchWindow,
    rates: FetchedRate[],
    errors: RateProviderError[],
  ): Promise<void> {
    const url = new URL(`${this.baseUrl}/rates`);
    url.searchParams.set('base', group.base);
    url.searchParams.set('quotes', group.quotes.join(','));
    if (window.kind === 'date') {
      url.searchParams.set('date', window.date);
    } else {
      url.searchParams.set('from', window.from);
      url.searchParams.set('to', window.to);
    }
    if (group.pinned) url.searchParams.set('providers', CBSL_PROVIDER_PARAM);

    const failAll = (code: 'NETWORK' | 'TIMEOUT' | 'HTTP' | 'PARSE', message: string) => {
      for (const pair of group.pairs) {
        errors.push(new RateProviderError(code, message, pair, window));
      }
    };

    let response: FetchResponseLike;
    try {
      response = await this.fetchImpl(url.toString(), {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      if (isTimeoutError(error) || isAbortError(error)) {
        failAll('TIMEOUT', `request timed out after ${this.timeoutMs}ms`);
      } else {
        failAll('NETWORK', 'network request failed');
      }
      return;
    }

    if (!response.ok) {
      failAll('HTTP', `upstream returned HTTP ${response.status}`);
      return;
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (isTimeoutError(error) || isAbortError(error)) {
        failAll('TIMEOUT', `response timed out after ${this.timeoutMs}ms`);
      } else {
        failAll('PARSE', 'response is not valid JSON');
      }
      return;
    }
    if (!Array.isArray(payload)) {
      failAll('PARSE', 'response is not a JSON array');
      return;
    }

    const requestedQuotes = new Set(group.quotes);
    const pairByKey = new Map(group.pairs.map((pair) => [`${pair.base}|${pair.quote}`, pair]));
    const accepted = new Set<string>();
    const failedPairs = new Set<string>();

    for (const item of payload) {
      if (!isRecord(item)) {
        failAll('PARSE', 'response row is not an object');
        return;
      }
      const base = typeof item['base'] === 'string' ? item['base'].toUpperCase() : '';
      const quote = typeof item['quote'] === 'string' ? item['quote'].toUpperCase() : '';
      if (base !== group.base || !requestedQuotes.has(quote)) continue;
      const pairKey = `${base}|${quote}`;
      const pair = pairByKey.get(pairKey);
      if (!pair) continue;

      const date = item['date'];
      if (typeof date !== 'string' || !isIsoDate(date)) {
        errors.push(new RateProviderError('PARSE', 'response row has an invalid date', pair, window));
        failedPairs.add(pairKey);
        continue;
      }
      if (window.kind === 'date') {
        if (date > window.date) {
          errors.push(
            new RateProviderError('PARSE', `response date ${date} is after requested date`, pair, window),
          );
          failedPairs.add(pairKey);
          continue;
        }
      } else if (date < window.from || date > window.to) {
        // Range responses may start with the latest prior observation; ignore dates outside
        // the bounded window (and never invent a row for a requested date without data).
        continue;
      }

      const normalized = normalizeRate(item['rate']);
      if (!normalized.ok) {
        errors.push(new RateProviderError('INVALID_RATE', normalized.message, pair, window));
        failedPairs.add(pairKey);
        continue;
      }
      rates.push({
        base: pair.base,
        quote: pair.quote,
        rateDate: date,
        rate: normalized.value,
        source: group.source,
      });
      accepted.add(pairKey);
    }

    for (const pair of group.pairs) {
      const pairKey = `${pair.base}|${pair.quote}`;
      if (accepted.has(pairKey) || failedPairs.has(pairKey)) continue;
      if (window.kind === 'date') {
        if (group.pinned) {
          errors.push(
            new RateProviderError(
              'PINNED_SOURCE_UNAVAILABLE',
              'pinned CBSL source has no rate for this pair/date; no fallback requested',
              pair,
              window,
            ),
          );
        } else {
          errors.push(new RateProviderError('NO_DATA', 'upstream has no rate for this pair/date', pair, window));
        }
      } else if (group.pinned) {
        errors.push(
          new RateProviderError(
            'PINNED_SOURCE_UNAVAILABLE',
            payload.length === 0
              ? 'pinned CBSL source returned no rows for this window; no fallback requested'
              : 'pinned CBSL source omitted this pair for the window; no fallback requested',
            pair,
            window,
          ),
        );
      }
    }
  }
}
