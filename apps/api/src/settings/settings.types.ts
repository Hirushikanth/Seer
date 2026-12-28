// Settings DTOs and constants (docs/planning/07-API-Contract.md sections 7 "Settings, export and
// deletion" and 8 DTOs User/SettingsUpdate/Preferences).
import type { Preferences, User } from '../auth/auth.types.js';

export type { Preferences, User };

export type DateFormat = NonNullable<Preferences['dateFormat']>;
export type NumberFormat = NonNullable<Preferences['numberFormat']>;
export type Theme = NonNullable<Preferences['theme']>;

export const SETTINGS_DATE_FORMATS: readonly DateFormat[] = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
];
export const SETTINGS_NUMBER_FORMATS: readonly NumberFormat[] = [
  '1,234.56',
  '1.234,56',
  '1 234,56',
];
export const SETTINGS_THEMES: readonly Theme[] = ['system', 'light', 'dark'];
export const MAX_TIME_ZONE_LENGTH = 64;

export interface SettingsPreferencesPatch {
  dateFormat?: DateFormat;
  numberFormat?: NumberFormat;
  theme?: Theme;
  defaultAccountId?: string | null;
}

export interface ParsedSettingsUpdate {
  reportingCurrency?: string;
  timeZone?: string;
  preferences?: SettingsPreferencesPatch;
}
