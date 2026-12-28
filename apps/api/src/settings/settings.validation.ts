// Strict request validation for PATCH /settings
// (docs/planning/07-API-Contract.md sections 4, 7 "Settings, export and deletion", 8
// SettingsUpdate/Preferences). Unknown fields at any level are rejected with 422
// VALIDATION_FAILED. Currency membership is checked against the currencies table in the service
// inside the user transaction; account ownership is checked there too.
import { isSupportedTimeZone, type ErrorField } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import {
  MAX_TIME_ZONE_LENGTH,
  SETTINGS_DATE_FORMATS,
  SETTINGS_NUMBER_FORMATS,
  SETTINGS_THEMES,
  type ParsedSettingsUpdate,
  type SettingsPreferencesPatch,
} from './settings.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_TOP_FIELDS = ['reportingCurrency', 'timeZone', 'preferences'] as const;
const ALLOWED_PREFERENCE_FIELDS = ['dateFormat', 'numberFormat', 'theme', 'defaultAccountId'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
}

function pushField(
  fields: ErrorField[],
  path: string,
  code: string,
  message: string,
): void {
  fields.push({ path, code, message });
}

function parsePreferences(value: unknown, fields: ErrorField[]): SettingsPreferencesPatch {
  if (!isPlainObject(value)) {
    pushField(fields, 'preferences', 'INVALID_TYPE', 'This field must be a JSON object.');
    return {};
  }
  const allowed = new Set<string>(ALLOWED_PREFERENCE_FIELDS);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      pushField(fields, `preferences.${key}`, 'UNKNOWN_FIELD', 'Unknown field.');
    }
  }
  const parsed: SettingsPreferencesPatch = {};

  if (Object.hasOwn(value, 'dateFormat') && value['dateFormat'] !== undefined) {
    const raw = value['dateFormat'];
    if (typeof raw !== 'string') {
      pushField(fields, 'preferences.dateFormat', 'INVALID_TYPE', 'This field must be a string.');
    } else if (!(SETTINGS_DATE_FORMATS as readonly string[]).includes(raw)) {
      pushField(
        fields,
        'preferences.dateFormat',
        'INVALID_ENUM',
        'Choose a valid date format.',
      );
    } else {
      parsed.dateFormat = raw as NonNullable<SettingsPreferencesPatch['dateFormat']>;
    }
  }

  if (Object.hasOwn(value, 'numberFormat') && value['numberFormat'] !== undefined) {
    const raw = value['numberFormat'];
    if (typeof raw !== 'string') {
      pushField(
        fields,
        'preferences.numberFormat',
        'INVALID_TYPE',
        'This field must be a string.',
      );
    } else if (!(SETTINGS_NUMBER_FORMATS as readonly string[]).includes(raw)) {
      pushField(
        fields,
        'preferences.numberFormat',
        'INVALID_ENUM',
        'Choose a valid number format.',
      );
    } else {
      parsed.numberFormat = raw as NonNullable<SettingsPreferencesPatch['numberFormat']>;
    }
  }

  if (Object.hasOwn(value, 'theme') && value['theme'] !== undefined) {
    const raw = value['theme'];
    if (typeof raw !== 'string') {
      pushField(fields, 'preferences.theme', 'INVALID_TYPE', 'This field must be a string.');
    } else if (!(SETTINGS_THEMES as readonly string[]).includes(raw)) {
      pushField(fields, 'preferences.theme', 'INVALID_ENUM', 'Choose a valid theme.');
    } else {
      parsed.theme = raw as NonNullable<SettingsPreferencesPatch['theme']>;
    }
  }

  if (Object.hasOwn(value, 'defaultAccountId') && value['defaultAccountId'] !== undefined) {
    const raw = value['defaultAccountId'];
    if (raw === null) {
      parsed.defaultAccountId = null;
    } else if (typeof raw !== 'string') {
      pushField(
        fields,
        'preferences.defaultAccountId',
        'INVALID_TYPE',
        'This field must be a UUID or null.',
      );
    } else if (!UUID_PATTERN.test(raw)) {
      pushField(
        fields,
        'preferences.defaultAccountId',
        'INVALID_FORMAT',
        'Enter a valid UUID.',
      );
    } else {
      parsed.defaultAccountId = raw;
    }
  }

  return parsed;
}

export function parseSettingsUpdate(body: unknown): ParsedSettingsUpdate {
  if (!isPlainObject(body)) {
    throw validationFailed([
      { path: 'body', code: 'INVALID_TYPE', message: 'Request body must be a JSON object.' },
    ]);
  }
  const fields: ErrorField[] = [];
  const keys = Object.keys(body);
  if (keys.length === 0) {
    pushField(fields, 'body', 'MIN_PROPERTIES', 'Provide at least one setting to update.');
  }
  const allowed = new Set<string>(ALLOWED_TOP_FIELDS);
  for (const key of keys) {
    if (!allowed.has(key)) pushField(fields, key, 'UNKNOWN_FIELD', 'Unknown field.');
  }

  const parsed: ParsedSettingsUpdate = {};

  if (Object.hasOwn(body, 'reportingCurrency') && body['reportingCurrency'] !== undefined) {
    const raw = body['reportingCurrency'];
    if (typeof raw !== 'string') {
      pushField(fields, 'reportingCurrency', 'INVALID_TYPE', 'This field must be a string.');
    } else if (raw.length !== 3 || !/^[A-Z]{3}$/.test(raw)) {
      pushField(
        fields,
        'reportingCurrency',
        'UNSUPPORTED_CURRENCY',
        'Choose a supported currency.',
      );
    } else {
      parsed.reportingCurrency = raw;
    }
  }

  if (Object.hasOwn(body, 'timeZone') && body['timeZone'] !== undefined) {
    const raw = body['timeZone'];
    if (typeof raw !== 'string') {
      pushField(fields, 'timeZone', 'INVALID_TYPE', 'This field must be a string.');
    } else if (codePointLength(raw) > MAX_TIME_ZONE_LENGTH || !isSupportedTimeZone(raw)) {
      pushField(fields, 'timeZone', 'INVALID_TIME_ZONE', 'Choose a valid IANA time zone.');
    } else {
      parsed.timeZone = raw;
    }
  }

  if (Object.hasOwn(body, 'preferences') && body['preferences'] !== undefined) {
    parsed.preferences = parsePreferences(body['preferences'], fields);
  }

  if (fields.length > 0) throw validationFailed(fields);
  return parsed;
}
