// Client-side validation mirroring the API identity and date rules. Advisory only: the API
// stays authoritative. Rule text follows apps/api/src/auth/validation.ts and
// apps/api/src/crypto/{username,password-policy,recovery-codes}.ts.
import { isValidIsoDate } from './format';

export const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{2,31}$/;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;
export const USERNAME_FORMAT_MESSAGE =
  'Username must be 3-32 characters: a letter followed by letters, digits, underscores or hyphens';
export const USERNAME_RESERVED_MESSAGE = 'Username is reserved';

// Mirrors RESERVED_USERNAMES in apps/api/src/crypto/username-policy.ts (compared lowercased).
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'support',
  'root',
  'system',
  'seer',
  'api',
  'auth',
  'login',
  'signup',
  'recovery',
  'profile',
  'settings',
  'help',
  'security',
  'billing',
]);

export const PASSWORD_MIN_CODE_POINTS = 15;
export const PASSWORD_MAX_CODE_POINTS = 64;
export const MAX_CANDIDATE_PASSWORD_CODE_POINTS = 256;

export const RECOVERY_CODE_PATTERN = /^[A-Za-z2-7]{26}$/;
export const RECOVERY_CODE_LENGTH = 26;
export const RECOVERY_CODE_MESSAGE = 'Enter a 26-character recovery code.';

export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

const REQUIRED_MESSAGE = 'This field is required.';

function invalid(code: string, message: string): ValidationResult {
  return { ok: false, code, message };
}

export function countCodePoints(value: string): number {
  return [...value].length;
}

export function normalizeUsername(username: string): string {
  return username.normalize('NFC');
}

export function validateUsername(username: string): ValidationResult {
  if (username === '') return invalid('REQUIRED', REQUIRED_MESSAGE);
  const normalized = normalizeUsername(username);
  const match = USERNAME_PATTERN.exec(normalized);
  if (
    match === null ||
    match[0] !== normalized ||
    normalized.length < USERNAME_MIN_LENGTH ||
    normalized.length > USERNAME_MAX_LENGTH
  ) {
    return invalid('USERNAME_INVALID_FORMAT', USERNAME_FORMAT_MESSAGE);
  }
  if (RESERVED_USERNAMES.has(normalized.toLowerCase())) {
    return invalid('USERNAME_RESERVED', USERNAME_RESERVED_MESSAGE);
  }
  return { ok: true };
}

// New-password rule for sign-up and recovery reset. Mirrors the API's length and
// username-containment checks; the small built-in obvious-password list is checked by the
// server only so the list is not duplicated in the client bundle.
export function validateNewPassword(password: string, username: string): ValidationResult {
  if (password === '') return invalid('REQUIRED', REQUIRED_MESSAGE);
  const normalized = password.normalize('NFC');
  const length = countCodePoints(normalized);
  if (length < PASSWORD_MIN_CODE_POINTS || length > PASSWORD_MAX_CODE_POINTS) {
    return invalid('PASSWORD_LENGTH', 'Password must be 15-64 Unicode code points');
  }
  const normalizedUsername = username.normalize('NFC');
  if (
    normalizedUsername !== '' &&
    normalized.toLowerCase().includes(normalizedUsername.toLowerCase())
  ) {
    return invalid('PASSWORD_CONTAINS_USERNAME', 'Password must not contain the username');
  }
  return { ok: true };
}

// Sign-in candidate check only: never applies the new-password rules to an existing password.
export function validateSigninPassword(password: string): ValidationResult {
  if (password === '') return invalid('REQUIRED', REQUIRED_MESSAGE);
  const length = countCodePoints(password);
  if (length > MAX_CANDIDATE_PASSWORD_CODE_POINTS) {
    return invalid(
      'INVALID_FORMAT',
      `Password must be 1-${String(MAX_CANDIDATE_PASSWORD_CODE_POINTS)} characters.`,
    );
  }
  return { ok: true };
}

export function validateRecoveryCode(code: string): ValidationResult {
  if (code === '') return invalid('REQUIRED', REQUIRED_MESSAGE);
  if (!RECOVERY_CODE_PATTERN.test(code)) {
    return invalid('INVALID_FORMAT', RECOVERY_CODE_MESSAGE);
  }
  return { ok: true };
}

export interface DateValidationOptions {
  readonly minDate?: string;
  readonly maxDate?: string;
}

// Strict YYYY-MM-DD calendar validation with optional inclusive bounds.
export function validateDateString(value: string, options: DateValidationOptions = {}): ValidationResult {
  if (value === '') return invalid('REQUIRED', REQUIRED_MESSAGE);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return invalid('INVALID_FORMAT', 'Enter a date as YYYY-MM-DD.');
  }
  if (!isValidIsoDate(value)) {
    return invalid('INVALID_DATE', 'Enter a real calendar date.');
  }
  const { minDate, maxDate } = options;
  if (minDate !== undefined && value < minDate) {
    return invalid(
      'TOO_EARLY',
      maxDate !== undefined
        ? `Date must be between ${minDate} and ${maxDate}.`
        : `Date must be on or after ${minDate}.`,
    );
  }
  if (maxDate !== undefined && value > maxDate) {
    return invalid(
      'TOO_LATE',
      minDate !== undefined
        ? `Date must be between ${minDate} and ${maxDate}.`
        : `Date must be on or before ${maxDate}.`,
    );
  }
  return { ok: true };
}
