// Pure form-value derivation, validation and PATCH payload building for Settings
// (docs/planning/07-API-Contract.md sections 7 "Settings, export and deletion", 8 User /
// SettingsUpdate / Preferences). Only changed fields are submitted, preferences are merged by
// the API field-by-field, and an empty payload is never sent ({} is rejected with 422).
import { isApiError } from '../../lib/api-client';
import type {
  DateFormat,
  NumberFormat,
  Preferences,
  ThemePreference,
  User,
} from '../../lib/types';

export const DATE_FORMAT_OPTIONS: readonly DateFormat[] = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
];
export const NUMBER_FORMAT_OPTIONS: readonly NumberFormat[] = [
  '1,234.56',
  '1.234,56',
  '1 234,56',
];
export const THEME_OPTIONS: readonly ThemePreference[] = ['system', 'light', 'dark'];
export const MAX_TIME_ZONE_LENGTH = 64;

/** TanStack Query key for GET /settings (updated in place after PATCH /settings). */
export const SETTINGS_QUERY_KEY = ['settings'] as const;

export interface SettingsFormValues {
  readonly reportingCurrency: string;
  readonly timeZone: string;
  readonly dateFormat: DateFormat;
  readonly numberFormat: NumberFormat;
  readonly theme: ThemePreference;
  /** Empty string means no default account (sent as null when clearing). */
  readonly defaultAccountId: string;
}

export type SettingsField =
  | 'reportingCurrency'
  | 'timeZone'
  | 'dateFormat'
  | 'numberFormat'
  | 'theme'
  | 'defaultAccountId';

export type SettingsFieldErrors = Partial<Record<SettingsField, string>>;

/** PATCH /settings body: only changed fields; preferences only changed keys. */
export interface SettingsUpdatePayload {
  reportingCurrency?: string;
  timeZone?: string;
  preferences?: Preferences;
}

export function formValuesFromUser(user: User): SettingsFormValues {
  return {
    reportingCurrency: user.reportingCurrency,
    timeZone: user.timeZone,
    dateFormat: user.preferences.dateFormat ?? 'YYYY-MM-DD',
    numberFormat: user.preferences.numberFormat ?? '1,234.56',
    theme: user.preferences.theme ?? 'system',
    defaultAccountId: user.preferences.defaultAccountId ?? '',
  };
}

function normalizedAccountId(value: string): string | null {
  return value === '' ? null : value;
}

// Partial-merge strategy: compare the draft against the saved baseline and include a top-level
// field only when it changed, and under `preferences` only the preference keys that changed.
// Clearing the default account sends `defaultAccountId: null` explicitly (omitting it would
// leave the old account in place because the API merges preferences by field).
export function buildSettingsPayload(
  baseline: SettingsFormValues,
  current: SettingsFormValues,
): SettingsUpdatePayload {
  const payload: SettingsUpdatePayload = {};
  if (current.reportingCurrency !== baseline.reportingCurrency) {
    payload.reportingCurrency = current.reportingCurrency;
  }
  const timeZone = current.timeZone.trim();
  if (timeZone !== baseline.timeZone.trim()) {
    payload.timeZone = timeZone;
  }
  const preferences: Preferences = {};
  if (current.dateFormat !== baseline.dateFormat) preferences.dateFormat = current.dateFormat;
  if (current.numberFormat !== baseline.numberFormat) {
    preferences.numberFormat = current.numberFormat;
  }
  if (current.theme !== baseline.theme) preferences.theme = current.theme;
  if (normalizedAccountId(current.defaultAccountId) !== normalizedAccountId(baseline.defaultAccountId)) {
    preferences.defaultAccountId = normalizedAccountId(current.defaultAccountId);
  }
  if (Object.keys(preferences).length > 0) payload.preferences = preferences;
  return payload;
}

export function isEmptySettingsPayload(payload: SettingsUpdatePayload): boolean {
  return Object.keys(payload).length === 0;
}

export function isIanaTimeZone(value: string): boolean {
  if (value === '') return false;
  try {
    // Instantiating the formatter validates the identifier against the runtime's IANA data.
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function validateSettingsValues(values: SettingsFormValues): SettingsFieldErrors {
  const errors: SettingsFieldErrors = {};
  const timeZone = values.timeZone.trim();
  if (timeZone === '') {
    errors.timeZone = 'This field is required.';
  } else if ([...timeZone].length > MAX_TIME_ZONE_LENGTH) {
    errors.timeZone = `Time zone must be at most ${String(MAX_TIME_ZONE_LENGTH)} characters.`;
  } else if (!isIanaTimeZone(timeZone)) {
    errors.timeZone = 'Choose a valid IANA time zone.';
  }
  return errors;
}

export interface MappedSettingsErrors {
  readonly fieldErrors: SettingsFieldErrors;
  readonly generalError: unknown;
}

const FIELD_BY_PATH: Readonly<Record<string, SettingsField>> = {
  reportingCurrency: 'reportingCurrency',
  timeZone: 'timeZone',
  'preferences.dateFormat': 'dateFormat',
  'preferences.numberFormat': 'numberFormat',
  'preferences.theme': 'theme',
  'preferences.defaultAccountId': 'defaultAccountId',
};

/** Maps PATCH /settings 422 field errors onto controls; keeps unmatched errors as general. */
export function mapSettingsApiErrors(error: unknown): MappedSettingsErrors {
  const fieldErrors: SettingsFieldErrors = {};
  if (isApiError(error) && error.status === 422 && error.fields.length > 0) {
    let unmatched = false;
    for (const field of error.fields) {
      const target = FIELD_BY_PATH[field.path];
      if (target === undefined) {
        unmatched = true;
      } else if (fieldErrors[target] === undefined) {
        fieldErrors[target] = field.message;
      }
    }
    return { fieldErrors, generalError: unmatched ? error : null };
  }
  if (isApiError(error) && error.code === 'NOT_FOUND') {
    return {
      fieldErrors: { defaultAccountId: 'That account was not found. Choose one of your accounts.' },
      generalError: null,
    };
  }
  return { fieldErrors, generalError: error };
}
