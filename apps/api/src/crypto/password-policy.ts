// New-password validation (D1) and sign-in candidate fast-fail.
//
// Governing rules:
// - docs/planning/07-API-Contract.md section 7 "Password setting (D1)" (line 371):
//   whenever a password is set, the NFC-normalized value must be 15-64 Unicode code
//   points, must not contain the username case-insensitively, and must not equal
//   (case-insensitively) an entry in a small built-in list of obvious common passwords
//   maintained in the API code. It is a limited built-in check, not a downloaded or
//   large blocklist. Violations return 422 VALIDATION_FAILED on the `password` field
//   (signup) or `newPassword` field (other routes) with a generic message; the value is
//   never echoed or logged. Sign-in does not apply this new-password check.
// - docs/planning/07-API-Contract.md section 8 Password type (line 391): "15-64 Unicode
//   code points after NFC; never trimmed; no username substring (case-insensitive) and
//   not in the small built-in obvious-password list".
// - docs/planning/01-PRD.md AUTH-1 (line 45) and 06-Implementation-Plan.md line 52:
//   spaces allowed, no composition rules, no trimming or silent truncation, NFC before
//   checking length, username containment case-insensitive, generic error without echo.
// - docs/planning/08-Security-and-Testing-Strategy.md line 76: the built-in list is
//   intentionally small and obvious (examples: passwordpassword, 123456789012345,
//   qwertyuiopasdfg, iloveyouiloveyou); it is NOT a downloaded or large blocklist.

export const PASSWORD_MIN_CODE_POINTS = 15;
export const PASSWORD_MAX_CODE_POINTS = 64;

export type PasswordField = 'password' | 'newPassword';

export type PasswordPolicyErrorCode =
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'PASSWORD_CONTAINS_USERNAME'
  | 'PASSWORD_TOO_COMMON';

export interface PasswordPolicyViolation {
  readonly field: PasswordField;
  readonly code: PasswordPolicyErrorCode;
  readonly message: string;
}

export type PasswordPolicyResult =
  | { readonly ok: true; readonly normalizedPassword: string }
  | ({ readonly ok: false } & PasswordPolicyViolation);

const MESSAGES: Readonly<Record<PasswordPolicyErrorCode, string>> = {
  PASSWORD_TOO_SHORT: 'Password must be 15-64 Unicode code points',
  PASSWORD_TOO_LONG: 'Password must be 15-64 Unicode code points',
  PASSWORD_CONTAINS_USERNAME: 'Password must not contain the username',
  PASSWORD_TOO_COMMON: 'Password is too common',
};

// D1 accepted limited check: a small built-in list of obvious common passwords kept in
// API code, matched by case-insensitive exact equality only (never substring). The list
// is deliberately not a downloaded blocklist (07-API-Contract.md line 371,
// 08-Security-and-Testing-Strategy.md line 76 and D1 decision line 265).
const COMMON_PASSWORDS_SOURCE: readonly string[] = [
  'password',
  'password1',
  'password123',
  'password1234',
  'password12345',
  'password123456',
  'password1234567',
  'password12345678',
  'password123456789',
  'password1234567890',
  'passwordpassword',
  'passwordpassword123',
  'passw0rdpassw0rd',
  'p@ssw0rdp@ssw0rd',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  '123456789012345',
  '1234567890123456',
  '111111111111111',
  '000000000000000',
  'qwerty',
  'qwertyuiop',
  'qwertyuiopasdfg',
  'qwertyuiop12345',
  'qwerty123456789',
  'asdfghjkl',
  'asdfghjklzxcvbn',
  '1q2w3e4r5t6y7u8i',
  '1qaz2wsx3edc4rfv',
  'q1w2e3r4t5y6u7i8',
  'abcdefghijklmnop',
  'abcdefghijklmnopqrstuvwxyz',
  'letmein',
  'letmeinletmein',
  'letmein12345678',
  'welcome',
  'welcomewelcome',
  'welcomewelcome1',
  'welcome12345678',
  'admin',
  'adminadminadmin',
  'administrator',
  'administrator1',
  'iloveyou',
  'iloveyouiloveyou',
  'iloveyou123456',
  'monkeymonkeymonkey',
  'dragon123456789',
  'footballfootball',
  'baseballbaseball',
  'sunshine12345678',
  'princess12345678',
  'trustno1trustno1',
  'correcthorsebatterystaple',
  'correcthorsebattery',
  'changemechangeme',
  'changeme12345678',
  'secretsecretsecret',
  'mypasswordmypassword',
  'thisismypassword',
  'superman12345678',
  'batmanbatmanbatman',
  'whatever12345678',
];

export const COMMON_PASSWORDS: readonly string[] = Object.freeze([
  ...new Set(COMMON_PASSWORDS_SOURCE.map((entry) => entry.normalize('NFC').toLowerCase())),
]);

const COMMON_PASSWORD_SET: ReadonlySet<string> = new Set(COMMON_PASSWORDS);

// Counts Unicode code points (not UTF-16 code units): an astral character such as an
// emoji counts once (07-API-Contract.md line 391, 06-Implementation-Plan.md line 52).
export function countCodePoints(value: string): number {
  return [...value].length;
}

export function normalizePassword(password: string): string {
  return password.normalize('NFC');
}

export function isCommonPassword(password: string): boolean {
  const normalized = password.normalize('NFC');
  return (
    countCodePoints(normalized) >= PASSWORD_MIN_CODE_POINTS &&
    countCodePoints(normalized) <= PASSWORD_MAX_CODE_POINTS &&
    COMMON_PASSWORD_SET.has(normalized.toLowerCase())
  );
}

type Failure = Extract<PasswordPolicyResult, { ok: false }>;

function fail(field: PasswordField, code: PasswordPolicyErrorCode): Failure {
  return { ok: false, field, code, message: MESSAGES[code] };
}

// Full new-password rule for sign-up, recovery reset, device-reset completion and
// password change (07-API-Contract.md line 371, 06-Implementation-Plan.md line 52).
// The password is NFC-normalized, never trimmed or truncated. The username check is
// skipped when the username is empty (e.g. sign-in candidate checks elsewhere).
export function validateNewPassword(
  password: string,
  username: string,
  field: PasswordField = 'password',
): PasswordPolicyResult {
  const normalized = password.normalize('NFC');
  const length = countCodePoints(normalized);
  if (length < PASSWORD_MIN_CODE_POINTS) {
    return fail(field, 'PASSWORD_TOO_SHORT');
  }
  if (length > PASSWORD_MAX_CODE_POINTS) {
    return fail(field, 'PASSWORD_TOO_LONG');
  }

  const normalizedUsername = username.normalize('NFC');
  if (normalizedUsername !== '') {
    if (normalized.toLowerCase().includes(normalizedUsername.toLowerCase())) {
      return fail(field, 'PASSWORD_CONTAINS_USERNAME');
    }
  }

  if (COMMON_PASSWORD_SET.has(normalized.toLowerCase())) {
    return fail(field, 'PASSWORD_TOO_COMMON');
  }

  return { ok: true, normalizedPassword: normalized };
}

// Sign-in fast-fail only: NFC plus 15-64 Unicode code points. Sign-in must not apply the
// new-password username/common-list check to an existing credential
// (07-API-Contract.md line 371, line 373).
export function validateCandidateFormat(password: string): boolean {
  const normalized = password.normalize('NFC');
  const length = countCodePoints(normalized);
  return length >= PASSWORD_MIN_CODE_POINTS && length <= PASSWORD_MAX_CODE_POINTS;
}
