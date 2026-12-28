import { describe, expect, it } from 'vitest';
import { addDays, isIsoDate, utcDateString } from './dates.js';
import { ALL_RATE_PAIRS, sourceForPair } from './pairs.js';
import {
  computeGapFillWindow,
  pairLockKey,
  RATE_FETCH_SINGLETON_LOCK,
  runKeyForUtcDate,
  validateFetchedRate,
} from './rate-fetch.job.js';

describe('date helpers', () => {
  it('validates real ISO dates and adds calendar days in UTC', () => {
    expect(isIsoDate('2026-12-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-2-3')).toBe(false);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(utcDateString(new Date('2026-12-28T23:59:59.999Z'))).toBe('2026-12-28');
  });
});

describe('rate fetch job naming and locks', () => {
  it('uses deterministic run keys and singleton/pair advisory lock keys', () => {
    expect(runKeyForUtcDate('2026-12-29')).toBe('rate-fetch:2026-12-29');
    expect(RATE_FETCH_SINGLETON_LOCK).toBe('seer:job:rate-fetch');
    expect(pairLockKey('frankfurter', { base: 'USD', quote: 'LKR' })).toBe(
      'seer:job:rate-fetch:frankfurter:USD:LKR',
    );
  });
});

describe('gap-fill window', () => {
  it('starts at the bounded horizon when nothing is stored instead of 2000-01-01', () => {
    expect(
      computeGapFillWindow({
        latestGlobalRateDate: null,
        today: '2026-12-28',
        horizonDays: 30,
      }),
    ).toEqual({ kind: 'range', from: '2026-11-29', to: '2026-12-28' });
    expect(
      computeGapFillWindow({
        latestGlobalRateDate: null,
        today: '2026-12-28',
        horizonDays: 1,
      }),
    ).toEqual({ kind: 'range', from: '2026-12-28', to: '2026-12-28' });
  });

  it('fills from the day after the latest stored global rate within the horizon', () => {
    expect(
      computeGapFillWindow({
        latestGlobalRateDate: '2026-12-24',
        today: '2026-12-28',
        horizonDays: 30,
      }),
    ).toEqual({ kind: 'range', from: '2026-12-25', to: '2026-12-28' });
  });

  it('bounds a stale latest rate to the horizon and skips when already current', () => {
    expect(
      computeGapFillWindow({
        latestGlobalRateDate: '2020-01-01',
        today: '2026-12-28',
        horizonDays: 5,
      }),
    ).toEqual({ kind: 'range', from: '2026-12-24', to: '2026-12-28' });
    expect(
      computeGapFillWindow({
        latestGlobalRateDate: '2026-12-28',
        today: '2026-12-28',
        horizonDays: 30,
      }),
    ).toBeNull();
  });

  it('rejects an invalid horizon', () => {
    expect(() =>
      computeGapFillWindow({
        latestGlobalRateDate: null,
        today: '2026-12-28',
        horizonDays: 0,
      }),
    ).toThrow(/horizonDays/);
  });
});

describe('fetched-rate validation before insert', () => {
  const maxDate = '2026-12-29';
  const base = {
    base: 'USD',
    quote: 'LKR',
    rateDate: '2026-12-28',
    rate: '333.5731',
    source: sourceForPair('USD', 'LKR'),
  } as const;

  it('accepts pinned LKR/CBSL and non-LKR/FRANKFURTER rates', () => {
    expect(ALL_RATE_PAIRS).toHaveLength(90);
    expect(validateFetchedRate(base, maxDate)).toBeNull();
    expect(
      validateFetchedRate(
        {
          base: 'USD',
          quote: 'EUR',
          rateDate: '2026-12-28',
          rate: '0.93659',
          source: sourceForPair('USD', 'EUR'),
        },
        maxDate,
      ),
    ).toBeNull();
  });

  it('rejects MANUAL, source substitution and invalid numeric/date values', () => {
    expect(validateFetchedRate({ ...base, rateDate: maxDate, source: 'MANUAL' }, maxDate)).toMatch(
      /source/,
    );
    expect(validateFetchedRate({ ...base, source: 'FRANKFURTER' }, maxDate)).toMatch(/pinned/);
    expect(validateFetchedRate({ ...base, rate: '0' }, maxDate)).not.toBeNull();
    expect(validateFetchedRate({ ...base, rate: '1.12345678901' }, maxDate)).not.toBeNull();
    expect(validateFetchedRate({ ...base, rateDate: '2026-12-30' }, maxDate)).toMatch(/rateDate/);
    expect(
      validateFetchedRate({ ...base, base: 'USD', quote: 'XYZ' }, maxDate),
    ).toMatch(/unsupported/);
    expect(
      validateFetchedRate({ ...base, base: 'USD', quote: 'USD' }, maxDate),
    ).toMatch(/differ/);
  });
});
