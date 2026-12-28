import { describe, expect, it } from 'vitest';
import {
  ALL_RATE_PAIRS,
  CBSL_PROVIDER_PARAM,
  RATE_SOURCE_CBSL,
  RATE_SOURCE_FRANKFURTER,
  requiresCbslSource,
  sourceForPair,
} from './pairs.js';
import {
  DEFAULT_RATE_PROVIDER_BASE_URL,
  FrankfurterRateProvider,
  type FetchLike,
  type FetchResponseLike,
} from './frankfurter-provider.js';

interface RecordedCall {
  readonly url: URL;
  readonly init: { signal: AbortSignal; headers: Record<string, string> };
}

function jsonResponse(body: unknown, status = 200): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function recordingFetch(
  handler: (url: URL, init: RecordedCall['init']) => FetchResponseLike | Promise<FetchResponseLike>,
): { calls: RecordedCall[]; fetchImpl: FetchLike } {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (rawUrl, init) => {
    const url = new URL(rawUrl);
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, fetchImpl };
}

describe('rate pair strategy and source policy', () => {
  it('defines 90 ordered distinct pairs across the 10 supported currencies', () => {
    expect(ALL_RATE_PAIRS).toHaveLength(90);
    expect(new Set(ALL_RATE_PAIRS.map((p) => `${p.base}/${p.quote}`)).size).toBe(90);
    expect(ALL_RATE_PAIRS.every((p) => p.base !== p.quote)).toBe(true);
    expect(ALL_RATE_PAIRS.filter((p) => requiresCbslSource(p.base, p.quote))).toHaveLength(18);
    expect(
      ALL_RATE_PAIRS.filter((p) => sourceForPair(p.base, p.quote) === RATE_SOURCE_CBSL),
    ).toHaveLength(18);
    expect(
      ALL_RATE_PAIRS.filter((p) => sourceForPair(p.base, p.quote) === RATE_SOURCE_FRANKFURTER),
    ).toHaveLength(72);
    expect(sourceForPair('USD', 'LKR')).toBe(RATE_SOURCE_CBSL);
    expect(sourceForPair('LKR', 'USD')).toBe(RATE_SOURCE_CBSL);
    expect(sourceForPair('USD', 'EUR')).toBe(RATE_SOURCE_FRANKFURTER);
  });
});

describe('FrankfurterRateProvider', () => {
  it('requests CBSL for LKR pairs, labels the source, and keeps non-LKR pairs on the FRANKFURTER blend', async () => {
    const { calls, fetchImpl } = recordingFetch((url) => {
      const base = url.searchParams.get('base') ?? '';
      const quotes = (url.searchParams.get('quotes') ?? '').split(',');
      const pinned = url.searchParams.get('providers') === CBSL_PROVIDER_PARAM;
      return jsonResponse(
        quotes.map((quote) => ({
          date: '2026-12-28',
          base,
          quote,
          rate: base === 'LKR' ? 0.0029978 : quote === 'LKR' ? 333.5731 : 0.93659,
          ...(pinned ? {} : {}),
        })),
      );
    });
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [
        { base: 'USD', quote: 'LKR' },
        { base: 'USD', quote: 'EUR' },
        { base: 'LKR', quote: 'USD' },
      ],
      window: { kind: 'date', date: '2026-12-28' },
    });

    expect(result.errors).toEqual([]);
    const byPair = new Map(result.rates.map((r) => [`${r.base}/${r.quote}`, r]));
    expect(byPair.get('USD/LKR')).toEqual({
      base: 'USD',
      quote: 'LKR',
      rateDate: '2026-12-28',
      rate: '333.5731',
      source: RATE_SOURCE_CBSL,
    });
    expect(byPair.get('LKR/USD')?.source).toBe(RATE_SOURCE_CBSL);
    expect(byPair.get('USD/EUR')?.source).toBe(RATE_SOURCE_FRANKFURTER);

    // One grouped request per base+provider split: LKR/USD (pinned), USD/LKR (pinned), USD/EUR (blend).
    expect(calls).toHaveLength(3);
    const pinnedCalls = calls.filter((c) => c.url.searchParams.get('providers') === 'CBSL');
    expect(pinnedCalls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url.origin + call.url.pathname).toBe('https://rates.example.test/v2/rates');
      expect(call.url.searchParams.get('date')).toBe('2026-12-28');
      expect(call.url.searchParams.has('source')).toBe(false);
      expect([...call.url.searchParams.keys()].sort()).toEqual(
        call.url.searchParams.has('providers')
          ? ['base', 'date', 'providers', 'quotes']
          : ['base', 'date', 'quotes'],
      );
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      expect(call.init.headers).toEqual({ Accept: 'application/json' });
    }
    const usdLkrCall = calls.find((c) => c.url.searchParams.get('quotes') === 'LKR');
    expect(usdLkrCall?.url.searchParams.get('providers')).toBe('CBSL');
    const usdEurCall = calls.find((c) => c.url.searchParams.get('quotes') === 'EUR');
    expect(usdEurCall?.url.searchParams.has('providers')).toBe(false);
  });

  it('covers all 90 pairs with 19 requests per single date and never sends user data', async () => {
    const { calls, fetchImpl } = recordingFetch((url) => {
      const base = url.searchParams.get('base') ?? '';
      const quotes = (url.searchParams.get('quotes') ?? '').split(',');
      return jsonResponse(
        quotes.map((quote) => ({ date: '2026-12-28', base, quote, rate: 1.5 })),
      );
    });
    const provider = new FrankfurterRateProvider({
      baseUrl: DEFAULT_RATE_PROVIDER_BASE_URL,
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: ALL_RATE_PAIRS,
      window: { kind: 'date', date: '2026-12-28' },
    });

    expect(result.errors).toEqual([]);
    expect(result.rates).toHaveLength(90);
    expect(new Set(result.rates.map((r) => `${r.base}/${r.quote}`)).size).toBe(90);
    expect(result.rates.filter((r) => r.source === RATE_SOURCE_CBSL)).toHaveLength(18);
    expect(result.rates.filter((r) => r.source === RATE_SOURCE_FRANKFURTER)).toHaveLength(72);
    // base LKR needs one CBSL request; the other nine bases need one blend + one CBSL request.
    expect(calls).toHaveLength(19);
    expect(calls.every((c) => c.url.origin === 'https://api.frankfurter.dev')).toBe(true);
    for (const call of calls) {
      const hasLkrQuote = (call.url.searchParams.get('quotes') ?? '').split(',').includes('LKR');
      const base = call.url.searchParams.get('base');
      if (base === 'LKR' || hasLkrQuote) {
        expect(call.url.searchParams.get('providers')).toBe('CBSL');
      } else {
        expect(call.url.searchParams.has('providers')).toBe(false);
      }
      expect([...call.url.searchParams.keys()].some((k) => /user|account|session/i.test(k))).toBe(
        false,
      );
    }
  });

  it('uses from/to for a bounded range and filters out rows outside the window', async () => {
    const { calls, fetchImpl } = recordingFetch((url) => {
      const base = url.searchParams.get('base') ?? '';
      const quote = url.searchParams.get('quotes') ?? '';
      if (url.searchParams.get('providers') === 'CBSL') {
        return jsonResponse([
          { date: '2026-12-18', base, quote, rate: 333.1 },
          { date: '2026-12-22', base, quote, rate: 333.2 },
          { date: '2026-12-28', base, quote, rate: 333.3 },
        ]);
      }
      return jsonResponse([{ date: '2026-12-21', base, quote, rate: 0.936 }]);
    });
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [
        { base: 'USD', quote: 'LKR' },
        { base: 'USD', quote: 'EUR' },
      ],
      window: { kind: 'range', from: '2026-12-20', to: '2026-12-28' },
    });

    expect(result.errors).toEqual([]);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url.searchParams.get('from')).toBe('2026-12-20');
      expect(call.url.searchParams.get('to')).toBe('2026-12-28');
      expect(call.url.searchParams.has('date')).toBe(false);
    }
    expect(
      result.rates
        .filter((r) => r.quote === 'LKR')
        .map((r) => [r.rateDate, r.rate, r.source]),
    ).toEqual([
      ['2026-12-22', '333.2', RATE_SOURCE_CBSL],
      ['2026-12-28', '333.3', RATE_SOURCE_CBSL],
    ]);
    expect(result.rates.find((r) => r.quote === 'EUR')).toEqual({
      base: 'USD',
      quote: 'EUR',
      rateDate: '2026-12-21',
      rate: '0.936',
      source: RATE_SOURCE_FRANKFURTER,
    });
  });

  it('reports an unavailable pinned CBSL source without falling back to an unpinned fetch', async () => {
    const { calls, fetchImpl } = recordingFetch((url) => {
      if (url.searchParams.get('providers') === 'CBSL') {
        return jsonResponse({ status: 503, message: 'unavailable' }, 503);
      }
      const base = url.searchParams.get('base') ?? '';
      const quotes = (url.searchParams.get('quotes') ?? '').split(',');
      return jsonResponse(
        quotes.map((quote) => ({ date: '2026-12-28', base, quote, rate: 0.93659 })),
      );
    });
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [
        { base: 'USD', quote: 'LKR' },
        { base: 'LKR', quote: 'USD' },
        { base: 'USD', quote: 'EUR' },
      ],
      window: { kind: 'date', date: '2026-12-28' },
    });

    expect(result.rates).toHaveLength(1);
    expect(result.rates[0]?.quote).toBe('EUR');
    expect(result.rates[0]?.source).toBe(RATE_SOURCE_FRANKFURTER);
    expect(result.errors.map((e) => [e.code, e.base, e.quote])).toEqual([
      ['HTTP', 'USD', 'LKR'],
      ['HTTP', 'LKR', 'USD'],
    ]);
    expect(calls).toHaveLength(3);
    const lkrCalls = calls.filter(
      (c) => c.url.searchParams.get('base') === 'LKR' || c.url.searchParams.get('quotes') === 'LKR',
    );
    expect(lkrCalls).toHaveLength(2);
    expect(lkrCalls.every((c) => c.url.searchParams.get('providers') === 'CBSL')).toBe(true);
  });

  it('treats a missing LKR row from CBSL as PINNED_SOURCE_UNAVAILABLE and never retries unpinned', async () => {
    const { calls, fetchImpl } = recordingFetch(() => jsonResponse([]));
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [{ base: 'GBP', quote: 'LKR' }],
      window: { kind: 'date', date: '2026-12-28' },
    });

    expect(result.rates).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      code: 'PINNED_SOURCE_UNAVAILABLE',
      base: 'GBP',
      quote: 'LKR',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.searchParams.get('providers')).toBe('CBSL');
  });

  it('treats an empty pinned CBSL range payload as PINNED_SOURCE_UNAVAILABLE without fallback', async () => {
    const { calls, fetchImpl } = recordingFetch(() => jsonResponse([]));
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [{ base: 'USD', quote: 'LKR' }],
      window: { kind: 'range', from: '2026-12-20', to: '2026-12-28' },
    });

    expect(result.rates).toEqual([]);
    expect(result.errors.map((e) => e.code)).toEqual(['PINNED_SOURCE_UNAVAILABLE']);
    expect(calls).toHaveLength(1);
  });

  it('reports a per-pair PINNED_SOURCE_UNAVAILABLE error when a non-empty pinned range response omits a requested pair', async () => {
    const { calls, fetchImpl } = recordingFetch((url) =>
      jsonResponse(
        url.searchParams.get('base') === 'LKR'
          ? [
              { date: '2026-12-22', base: 'LKR', quote: 'USD', rate: 0.003 },
              { date: '2026-12-28', base: 'LKR', quote: 'USD', rate: 0.0031 },
            ]
          : [],
      ),
    );
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [
        { base: 'LKR', quote: 'USD' },
        { base: 'LKR', quote: 'EUR' },
      ],
      window: { kind: 'range', from: '2026-12-20', to: '2026-12-28' },
    });

    expect(result.rates.map((rate) => `${rate.base}/${rate.quote}@${rate.rateDate}`)).toEqual([
      'LKR/USD@2026-12-22',
      'LKR/USD@2026-12-28',
    ]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      code: 'PINNED_SOURCE_UNAVAILABLE',
      base: 'LKR',
      quote: 'EUR',
      window: { kind: 'range', from: '2026-12-20', to: '2026-12-28' },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.searchParams.get('providers')).toBe('CBSL');
  });

  it('returns typed network and timeout errors per pair while other groups still succeed', async () => {
    const { fetchImpl } = recordingFetch(async (url, init) => {
      if (url.searchParams.get('providers') === 'CBSL') {
        throw new TypeError('fetch failed');
      }
      if (url.searchParams.get('base') === 'EUR') {
        await new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
          });
        });
      }
      const base = url.searchParams.get('base') ?? '';
      const quotes = (url.searchParams.get('quotes') ?? '').split(',');
      return jsonResponse(
        quotes.map((quote) => ({ date: '2026-12-28', base, quote, rate: 1.25 })),
      );
    });
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      timeoutMs: 5,
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [
        { base: 'USD', quote: 'LKR' },
        { base: 'EUR', quote: 'USD' },
        { base: 'USD', quote: 'GBP' },
      ],
      window: { kind: 'date', date: '2026-12-28' },
    });

    expect(result.rates.map((r) => `${r.base}/${r.quote}`)).toEqual(['USD/GBP']);
    expect(result.errors.map((e) => [e.code, e.base, e.quote])).toEqual([
      ['NETWORK', 'USD', 'LKR'],
      ['TIMEOUT', 'EUR', 'USD'],
    ]);
  });

  it('maps HTTP, parse and invalid-rate failures to typed errors with partial success', async () => {
    const providerFor = (handler: () => FetchResponseLike): FrankfurterRateProvider =>
      new FrankfurterRateProvider({
        baseUrl: 'https://rates.example.test/v2',
        fetchImpl: async () => handler(),
      });

    const http = await providerFor(() => jsonResponse({}, 422)).fetchRates({
      pairs: [{ base: 'USD', quote: 'EUR' }],
      window: { kind: 'date', date: '2026-12-28' },
    });
    expect(http.errors[0]?.code).toBe('HTTP');

    const invalidJson = await providerFor(() => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('bad json');
      },
    })).fetchRates({
      pairs: [{ base: 'USD', quote: 'EUR' }],
      window: { kind: 'date', date: '2026-12-28' },
    });
    expect(invalidJson.errors[0]?.code).toBe('PARSE');

    const nonArray = await providerFor(() => jsonResponse({ rates: [] })).fetchRates({
      pairs: [{ base: 'USD', quote: 'EUR' }],
      window: { kind: 'date', date: '2026-12-28' },
    });
    expect(nonArray.errors[0]?.code).toBe('PARSE');

    const mixed = await providerFor(() =>
      jsonResponse([
        { date: '2026-12-28', base: 'USD', quote: 'EUR', rate: 0.93 },
        { date: '2026-12-28', base: 'USD', quote: 'GBP', rate: -1 },
        { date: '2026-12-28', base: 'USD', quote: 'JPY', rate: 150 },
        { date: '2026-12-28', base: 'USD', quote: 'CAD', rate: 1.4 },
        { date: '2026-12-28', base: 'USD', quote: 'SGD', rate: 1.3 },
      ]),
    ).fetchRates({
      pairs: ['EUR', 'GBP', 'JPY', 'CAD', 'SGD', 'AUD'].map((quote) => ({
        base: 'USD',
        quote,
      })),
      window: { kind: 'date', date: '2026-12-28' },
    });
    expect(
      mixed.rates.map((r) => `${r.base}/${r.quote}`).sort(),
    ).toEqual(['USD/CAD', 'USD/EUR', 'USD/JPY', 'USD/SGD']);
    expect(mixed.errors.map((e) => [e.code, e.quote]).sort()).toEqual([
      ['INVALID_RATE', 'GBP'],
      ['NO_DATA', 'AUD'],
    ]);
  });

  it('rejects rates with more than 10 decimals or a future date and expands exponent notation', async () => {
    const { fetchImpl } = recordingFetch(() =>
      jsonResponse([
        { date: '2026-12-28', base: 'USD', quote: 'EUR', rate: 1e-7 },
        { date: '2026-12-28', base: 'USD', quote: 'GBP', rate: 0.00000000001 },
        { date: '2026-12-29', base: 'USD', quote: 'JPY', rate: 150 },
      ]),
    );
    const provider = new FrankfurterRateProvider({
      baseUrl: 'https://rates.example.test/v2',
      fetchImpl,
    });

    const result = await provider.fetchRates({
      pairs: [
        { base: 'USD', quote: 'EUR' },
        { base: 'USD', quote: 'GBP' },
        { base: 'USD', quote: 'JPY' },
      ],
      window: { kind: 'date', date: '2026-12-28' },
    });

    expect(result.rates).toEqual([
      {
        base: 'USD',
        quote: 'EUR',
        rateDate: '2026-12-28',
        rate: '0.0000001',
        source: RATE_SOURCE_FRANKFURTER,
      },
    ]);
    expect(result.errors.map((e) => [e.code, e.quote]).sort()).toEqual([
      ['INVALID_RATE', 'GBP'],
      ['PARSE', 'JPY'],
    ]);
  });
});
