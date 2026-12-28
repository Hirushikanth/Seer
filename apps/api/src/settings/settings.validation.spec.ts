import { SeerError, type ErrorField } from '../common/errors/index.js';
import { parseSettingsUpdate, validationFailed } from './settings.validation.js';
import { MAX_TIME_ZONE_LENGTH } from './settings.types.js';

function capture(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    if (error instanceof SeerError) return error;
    throw error;
  }
  throw new Error('expected SeerError');
}

function fieldFor(error: SeerError, path: string): ErrorField | undefined {
  return error.fields?.find((field) => field.path === path);
}

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';

describe('parseSettingsUpdate', () => {
  it('parses reportingCurrency, timeZone and preferences including explicit null defaultAccountId', () => {
    expect(
      parseSettingsUpdate({
        reportingCurrency: 'USD',
        timeZone: 'Asia/Colombo',
        preferences: {
          dateFormat: 'DD/MM/YYYY',
          numberFormat: '1.234,56',
          theme: 'dark',
          defaultAccountId: ACCOUNT_ID,
        },
      }),
    ).toEqual({
      reportingCurrency: 'USD',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1.234,56',
        theme: 'dark',
        defaultAccountId: ACCOUNT_ID,
      },
    });

    expect(parseSettingsUpdate({ preferences: { defaultAccountId: null } })).toEqual({
      preferences: { defaultAccountId: null },
    });
    // An explicitly empty preferences object is present (minProperties 1 satisfied) and merges
    // nothing; the service still updates the same preferences value.
    expect(parseSettingsUpdate({ preferences: {} })).toEqual({ preferences: {} });
  });

  it('rejects empty, non-object bodies and unknown fields at any level', () => {
    const empty = capture(() => parseSettingsUpdate({}));
    expect(empty.status).toBe(422);
    expect(empty.code).toBe('VALIDATION_FAILED');
    expect(fieldFor(empty, 'body')?.code).toBe('MIN_PROPERTIES');

    for (const body of [null, [], 'x', 5]) {
      const error = capture(() => parseSettingsUpdate(body));
      expect(error.status).toBe(422);
      expect(fieldFor(error, 'body')?.code).toBe('INVALID_TYPE');
    }

    const unknownTop = capture(() => parseSettingsUpdate({ theme: 'dark' }));
    expect(fieldFor(unknownTop, 'theme')?.code).toBe('UNKNOWN_FIELD');

    const unknownPref = capture(() =>
      parseSettingsUpdate({ preferences: { theme: 'light', extra: true } }),
    );
    expect(fieldFor(unknownPref, 'preferences.extra')?.code).toBe('UNKNOWN_FIELD');

    const wrongPrefsType = capture(() => parseSettingsUpdate({ preferences: null }));
    expect(fieldFor(wrongPrefsType, 'preferences')?.code).toBe('INVALID_TYPE');
  });

  it('rejects invalid enums, currencies, time zones and defaultAccountId shapes', () => {
    const bad = capture(() =>
      parseSettingsUpdate({
        reportingCurrency: 'usd',
        timeZone: '+05:30',
        preferences: {
          dateFormat: 'ISO',
          numberFormat: '1,234',
          theme: 'sepia',
          defaultAccountId: 'not-a-uuid',
        },
      }),
    );
    expect(fieldFor(bad, 'reportingCurrency')?.code).toBe('UNSUPPORTED_CURRENCY');
    expect(fieldFor(bad, 'timeZone')?.code).toBe('INVALID_TIME_ZONE');
    expect(fieldFor(bad, 'preferences.dateFormat')?.code).toBe('INVALID_ENUM');
    expect(fieldFor(bad, 'preferences.numberFormat')?.code).toBe('INVALID_ENUM');
    expect(fieldFor(bad, 'preferences.theme')?.code).toBe('INVALID_ENUM');
    expect(fieldFor(bad, 'preferences.defaultAccountId')?.code).toBe('INVALID_FORMAT');

    const wrongTypes = capture(() =>
      parseSettingsUpdate({
        reportingCurrency: 123,
        timeZone: 5,
        preferences: {
          dateFormat: 1,
          defaultAccountId: 42,
        },
      }),
    );
    expect(fieldFor(wrongTypes, 'reportingCurrency')?.code).toBe('INVALID_TYPE');
    expect(fieldFor(wrongTypes, 'timeZone')?.code).toBe('INVALID_TYPE');
    expect(fieldFor(wrongTypes, 'preferences.dateFormat')?.code).toBe('INVALID_TYPE');
    expect(fieldFor(wrongTypes, 'preferences.defaultAccountId')?.code).toBe('INVALID_TYPE');

    const longZone = capture(() =>
      parseSettingsUpdate({ timeZone: 'A'.repeat(MAX_TIME_ZONE_LENGTH + 1) }),
    );
    expect(fieldFor(longZone, 'timeZone')?.code).toBe('INVALID_TIME_ZONE');
  });

  it('keeps the shared validation failure envelope helper stable', () => {
    const error = validationFailed([
      { path: 'timeZone', code: 'INVALID_TIME_ZONE', message: 'm' },
    ]);
    expect(error.status).toBe(422);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toBe('Check the highlighted fields.');
  });
});
