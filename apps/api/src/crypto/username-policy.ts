// Username format validation and NFC normalization.
//
// Governing rules:
// - docs/planning/07-API-Contract.md section 8 Username type (line 390):
//   `^[A-Za-z][A-Za-z0-9_-]{2,31}$`, not reserved; line 4229: "not a reserved name.
//   Case-insensitive uniqueness."
// - docs/planning/01-PRD.md AUTH-1 (line 45): usernames are 3-32 ASCII characters
//   matching `[A-Za-z][A-Za-z0-9_-]{2,31}`, lower-cased for uniqueness, immutable after
//   sign-up; username lookup uses NFC.
// - docs/planning/04-Database-Design.md line 82: username matches the pattern, is not a
//   reserved word and is unique on lower(username).
// - schema/seer-v0.2.sql lines 11-16 and 35: the DB CHECK carries the same pattern and the
//   reserved-word list; users_username_lower_key enforces case-insensitive uniqueness.
//   This module validates format only; uniqueness (409 USERNAME_TAKEN) is the database's
//   responsibility (07-API-Contract.md line 160).

export const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{2,31}$/;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;

// Reserved words from schema/seer-v0.2.sql lines 14-16, compared as lower(username) as
// the database CHECK does. The contract says "not reserved" (07-API-Contract.md lines
// 390 and 4229); this list mirrors the schema constraint so the API rejects with 422
// before the database CHECK would fail.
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

export type UsernameErrorCode = 'USERNAME_INVALID_FORMAT' | 'USERNAME_RESERVED';

export interface UsernamePolicyViolation {
  readonly field: 'username';
  readonly code: UsernameErrorCode;
  readonly message: string;
}

export type UsernamePolicyResult =
  | { readonly ok: true; readonly normalizedUsername: string }
  | ({ readonly ok: false } & UsernamePolicyViolation);

const USERNAME_MESSAGES: Readonly<Record<UsernameErrorCode, string>> = {
  USERNAME_INVALID_FORMAT:
    'Username must be 3-32 characters: a letter followed by letters, digits, underscores or hyphens',
  USERNAME_RESERVED: 'Username is reserved',
};

export function normalizeUsername(username: string): string {
  return username.normalize('NFC');
}

// NFC-normalizes then checks the exact pattern, length and reserved list. No trimming or
// case conversion of the returned value beyond NFC: the database lowercases for
// uniqueness (schema/seer-v0.2.sql line 35) and the stored username stays as supplied.
export function validateUsername(username: string): UsernamePolicyResult {
  const normalized = username.normalize('NFC');
  // JavaScript `$` also matches before a trailing line terminator, so require the match
  // to span the whole normalized value and check the ASCII length bounds explicitly.
  const match = USERNAME_PATTERN.exec(normalized);
  if (
    match === null ||
    match[0] !== normalized ||
    normalized.length < USERNAME_MIN_LENGTH ||
    normalized.length > USERNAME_MAX_LENGTH
  ) {
    return {
      ok: false,
      field: 'username',
      code: 'USERNAME_INVALID_FORMAT',
      message: USERNAME_MESSAGES.USERNAME_INVALID_FORMAT,
    };
  }

  if (RESERVED_USERNAMES.has(normalized.toLowerCase())) {
    return {
      ok: false,
      field: 'username',
      code: 'USERNAME_RESERVED',
      message: USERNAME_MESSAGES.USERNAME_RESERVED,
    };
  }

  return { ok: true, normalizedUsername: normalized };
}
