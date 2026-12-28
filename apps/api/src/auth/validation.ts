// Request validation for identity endpoints (docs/planning/07-API-Contract.md sections 4, 7, 8).
// Unknown fields are rejected with 422 VALIDATION_FAILED; field messages are generic server copy
// and never echo request values, passwords or codes.
import {
  validateNewPassword,
  validateUsername,
  RECOVERY_CODE_PATTERN,
  countCodePoints,
  type PasswordField,
} from '../crypto/index.js';
import { SeerError, type ErrorField } from '../common/errors/index.js';
import {
  LEGAL_VERSION_MAX_LENGTH,
  MAX_CANDIDATE_PASSWORD_CODE_POINTS,
  MAX_TIME_ZONE_LENGTH,
  MAX_USERNAME_LENGTH,
} from './auth.constants.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const GENERIC_PASSWORD_MESSAGE = 'Password does not meet the requirements.';

const SIGNUP_FIELDS = [
  'username',
  'password',
  'adultConfirmed',
  'termsVersion',
  'privacyNoticeVersion',
  'reportingCurrency',
  'timeZone',
] as const;
const SIGNIN_FIELDS = ['username', 'password'] as const;
const RECOVERY_FIELDS = ['username', 'recoveryCode', 'newPassword'] as const;
const PASSWORD_CONFIRM_FIELDS = ['password'] as const;
const PASSWORD_CHANGE_FIELDS = ['currentPassword', 'newPassword'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ensureObject(body: unknown, fieldErrors: ErrorField[]): Record<string, unknown> {
  if (!isPlainObject(body)) {
    fieldErrors.push({
      path: 'body',
      code: 'INVALID_TYPE',
      message: 'Request body must be a JSON object.',
    });
    return {};
  }
  return body;
}

function rejectUnknownFields(
  body: Record<string, unknown>,
  allowed: readonly string[],
  fieldErrors: ErrorField[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(body)) {
    if (!allowedSet.has(key)) {
      fieldErrors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }
}

function readString(
  body: Record<string, unknown>,
  key: string,
  fieldErrors: ErrorField[],
  required: boolean,
): string | undefined {
  const value = body[key];
  if (value === undefined) {
    if (required) {
      fieldErrors.push({ path: key, code: 'REQUIRED', message: 'This field is required.' });
    }
    return undefined;
  }
  if (typeof value !== 'string') {
    fieldErrors.push({ path: key, code: 'INVALID_TYPE', message: 'This field must be a string.' });
    return undefined;
  }
  return value;
}

export function validateUsernameField(
  username: string,
  fieldErrors: ErrorField[],
): string | null {
  const result = validateUsername(username);
  if (!result.ok) {
    fieldErrors.push({
      path: 'username',
      code: result.code,
      message: result.message,
    });
    return null;
  }
  return result.normalizedUsername;
}

export function assertNewPassword(
  password: string,
  username: string,
  field: PasswordField,
): string {
  const result = validateNewPassword(password, username, field);
  if (!result.ok) {
    throw validationFailed([
      { path: field, code: result.code, message: GENERIC_PASSWORD_MESSAGE },
    ]);
  }
  return result.normalizedPassword;
}

export function isValidTimeZone(value: string): boolean {
  if (value.length === 0 || countCodePoints(value) > MAX_TIME_ZONE_LENGTH) return false;
  if (value.trim() !== value) return false;
  // Intl also accepts UTC offsets like "+05:30"; the contract asks for a valid IANA identifier.
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function validateLegalVersionField(
  value: string,
  current: string,
  path: string,
  label: string,
  fieldErrors: ErrorField[],
): void {
  const length = countCodePoints(value);
  if (length < 1 || length > LEGAL_VERSION_MAX_LENGTH) {
    fieldErrors.push({
      path,
      code: 'INVALID_FORMAT',
      message: `${label} must be 1-${String(LEGAL_VERSION_MAX_LENGTH)} characters.`,
    });
    return;
  }
  if (value !== current) {
    fieldErrors.push({
      path,
      code: 'VERSION_MISMATCH',
      message: `${label} is not the current version.`,
    });
  }
}

export interface ParsedSignup {
  username: string;
  password: string;
  reportingCurrency: string | undefined;
  timeZone: string;
}

export function parseSignupBody(
  body: unknown,
  legal: { termsVersion: string; privacyNoticeVersion: string },
): ParsedSignup {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, SIGNUP_FIELDS, fieldErrors);

  const rawUsername = readString(obj, 'username', fieldErrors, true);
  let normalizedUsername: string | null = null;
  if (rawUsername !== undefined) {
    if (rawUsername.length > MAX_USERNAME_LENGTH * 4) {
      fieldErrors.push({
        path: 'username',
        code: 'USERNAME_INVALID_FORMAT',
        message: 'Username must be 3-32 characters: a letter followed by letters, digits, underscores or hyphens',
      });
    } else {
      normalizedUsername = validateUsernameField(rawUsername, fieldErrors);
    }
  }

  const rawPassword = readString(obj, 'password', fieldErrors, true);
  if (rawPassword !== undefined) {
    const result = validateNewPassword(
      rawPassword,
      normalizedUsername ?? rawUsername ?? '',
      'password',
    );
    if (!result.ok) {
      fieldErrors.push({
        path: 'password',
        code: result.code,
        message: GENERIC_PASSWORD_MESSAGE,
      });
    }
  }

  if (obj['adultConfirmed'] !== true) {
    fieldErrors.push({
      path: 'adultConfirmed',
      code: 'ADULT_CONFIRMATION_REQUIRED',
      message: 'You must confirm that you are 18 or over.',
    });
  }

  const termsVersion = readString(obj, 'termsVersion', fieldErrors, true);
  if (termsVersion !== undefined) {
    validateLegalVersionField(
      termsVersion,
      legal.termsVersion,
      'termsVersion',
      'Terms version',
      fieldErrors,
    );
  }
  const privacyNoticeVersion = readString(obj, 'privacyNoticeVersion', fieldErrors, true);
  if (privacyNoticeVersion !== undefined) {
    validateLegalVersionField(
      privacyNoticeVersion,
      legal.privacyNoticeVersion,
      'privacyNoticeVersion',
      'Privacy notice version',
      fieldErrors,
    );
  }

  let reportingCurrency: string | undefined;
  if (obj['reportingCurrency'] !== undefined) {
    const value = obj['reportingCurrency'];
    if (typeof value !== 'string') {
      fieldErrors.push({
        path: 'reportingCurrency',
        code: 'INVALID_TYPE',
        message: 'This field must be a string.',
      });
    } else if (value.length !== 3) {
      fieldErrors.push({
        path: 'reportingCurrency',
        code: 'UNSUPPORTED_CURRENCY',
        message: 'Choose a supported currency.',
      });
    } else {
      reportingCurrency = value;
    }
  }

  let timeZone = 'UTC';
  if (obj['timeZone'] !== undefined) {
    const value = obj['timeZone'];
    if (typeof value !== 'string') {
      fieldErrors.push({
        path: 'timeZone',
        code: 'INVALID_TYPE',
        message: 'This field must be a string.',
      });
    } else if (!isValidTimeZone(value)) {
      fieldErrors.push({
        path: 'timeZone',
        code: 'INVALID_TIME_ZONE',
        message: 'Choose a valid IANA time zone.',
      });
    } else {
      timeZone = value;
    }
  }

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return {
    username: normalizedUsername as string,
    password: rawPassword as string,
    reportingCurrency,
    timeZone,
  };
}

export interface ParsedSignin {
  username: string;
  password: string;
}

export function parseSigninBody(body: unknown): ParsedSignin {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, SIGNIN_FIELDS, fieldErrors);

  const rawUsername = readString(obj, 'username', fieldErrors, true);
  let username = '';
  if (rawUsername !== undefined) {
    const normalized = validateUsernameField(rawUsername, fieldErrors);
    if (normalized !== null) username = normalized;
  }

  const password = readString(obj, 'password', fieldErrors, true);
  if (password !== undefined) {
    const length = countCodePoints(password);
    if (length < 1 || length > MAX_CANDIDATE_PASSWORD_CODE_POINTS) {
      fieldErrors.push({
        path: 'password',
        code: 'INVALID_FORMAT',
        message: `Password must be 1-${String(MAX_CANDIDATE_PASSWORD_CODE_POINTS)} characters.`,
      });
    }
  }

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { username, password: password as string };
}

export interface ParsedRecovery {
  username: string;
  recoveryCode: string;
  newPassword: string;
}

export function parseRecoveryBody(body: unknown): ParsedRecovery {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, RECOVERY_FIELDS, fieldErrors);

  const rawUsername = readString(obj, 'username', fieldErrors, true);
  let username = '';
  if (rawUsername !== undefined) {
    const normalized = validateUsernameField(rawUsername, fieldErrors);
    if (normalized !== null) username = normalized;
  }

  const recoveryCode = readString(obj, 'recoveryCode', fieldErrors, true);
  if (recoveryCode !== undefined && !RECOVERY_CODE_PATTERN.test(recoveryCode)) {
    fieldErrors.push({
      path: 'recoveryCode',
      code: 'INVALID_FORMAT',
      message: 'Enter a 26-character recovery code.',
    });
  }

  const newPassword = readString(obj, 'newPassword', fieldErrors, true);

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return {
    username,
    recoveryCode: recoveryCode as string,
    newPassword: newPassword as string,
  };
}

export function parsePasswordConfirmBody(body: unknown): { password: string } {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, PASSWORD_CONFIRM_FIELDS, fieldErrors);
  const password = readString(obj, 'password', fieldErrors, true);
  if (password !== undefined) {
    const length = countCodePoints(password);
    if (length < 1 || length > MAX_CANDIDATE_PASSWORD_CODE_POINTS) {
      fieldErrors.push({
        path: 'password',
        code: 'INVALID_FORMAT',
        message: `Password must be 1-${String(MAX_CANDIDATE_PASSWORD_CODE_POINTS)} characters.`,
      });
    }
  }
  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { password: password as string };
}

export function parsePasswordChangeBody(body: unknown): {
  currentPassword: string;
  newPassword: string;
} {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, PASSWORD_CHANGE_FIELDS, fieldErrors);
  const currentPassword = readString(obj, 'currentPassword', fieldErrors, true);
  if (currentPassword !== undefined) {
    const length = countCodePoints(currentPassword);
    if (length < 1 || length > MAX_CANDIDATE_PASSWORD_CODE_POINTS) {
      fieldErrors.push({
        path: 'currentPassword',
        code: 'INVALID_FORMAT',
        message: `Password must be 1-${String(MAX_CANDIDATE_PASSWORD_CODE_POINTS)} characters.`,
      });
    }
  }
  const newPassword = readString(obj, 'newPassword', fieldErrors, true);
  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return {
    currentPassword: currentPassword as string,
    newPassword: newPassword as string,
  };
}

const DEVICE_CREATE_FIELDS = ['name', 'platform'] as const;
const DEVICE_NAME_MAX_CODE_POINTS = 64;
const DEVICE_PLATFORM_MAX_CODE_POINTS = 100;
const DEVICE_RESET_COMPLETE_FIELDS = ['newPassword'] as const;
const DELETION_FIELDS = ['password', 'confirm'] as const;
export const DELETION_CONFIRMATION = 'DELETE MY ACCOUNT';

export interface ParsedDeviceCreate {
  name: string;
  platform: string;
}

// POST /trusted-devices body DeviceCreate { name 1-64, platform 1-100 }
// (07-API-Contract.md section 8). Values are not echoed in field messages.
export function parseDeviceCreateBody(body: unknown): ParsedDeviceCreate {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, DEVICE_CREATE_FIELDS, fieldErrors);

  const name = readString(obj, 'name', fieldErrors, true);
  if (name !== undefined) {
    const length = countCodePoints(name);
    if (length < 1 || length > DEVICE_NAME_MAX_CODE_POINTS) {
      fieldErrors.push({
        path: 'name',
        code: 'INVALID_FORMAT',
        message: `Name must be 1-${String(DEVICE_NAME_MAX_CODE_POINTS)} characters.`,
      });
    }
  }

  const platform = readString(obj, 'platform', fieldErrors, true);
  if (platform !== undefined) {
    const length = countCodePoints(platform);
    if (length < 1 || length > DEVICE_PLATFORM_MAX_CODE_POINTS) {
      fieldErrors.push({
        path: 'platform',
        code: 'INVALID_FORMAT',
        message: `Platform must be 1-${String(DEVICE_PLATFORM_MAX_CODE_POINTS)} characters.`,
      });
    }
  }

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { name: name as string, platform: platform as string };
}

// POST /auth/device-reset/complete body DeviceResetComplete { newPassword }.
// The D1 password-setting rule is applied separately with assertNewPassword so the field error
// uses the generic password message on path newPassword.
export function parseDeviceResetCompleteBody(body: unknown): { newPassword: string } {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, DEVICE_RESET_COMPLETE_FIELDS, fieldErrors);
  const newPassword = readString(obj, 'newPassword', fieldErrors, true);
  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { newPassword: newPassword as string };
}

export interface ParsedDeletion {
  password: string;
  confirm: string;
}

// POST /profile/deletion body DeletionRequest { password, confirm } where confirm must equal
// "DELETE MY ACCOUNT" exactly (07-API-Contract.md sections 7 and 8).
export function parseDeletionBody(body: unknown): ParsedDeletion {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors);
  rejectUnknownFields(obj, DELETION_FIELDS, fieldErrors);

  const password = readString(obj, 'password', fieldErrors, true);
  if (password !== undefined) {
    const length = countCodePoints(password);
    if (length < 1 || length > MAX_CANDIDATE_PASSWORD_CODE_POINTS) {
      fieldErrors.push({
        path: 'password',
        code: 'INVALID_FORMAT',
        message: `Password must be 1-${String(MAX_CANDIDATE_PASSWORD_CODE_POINTS)} characters.`,
      });
    }
  }

  const confirm = readString(obj, 'confirm', fieldErrors, true);
  if (confirm !== undefined && confirm !== DELETION_CONFIRMATION) {
    fieldErrors.push({
      path: 'confirm',
      code: 'CONFIRMATION_MISMATCH',
      message: `Type ${DELETION_CONFIRMATION} to confirm.`,
    });
  }

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { password: password as string, confirm: confirm as string };
}
