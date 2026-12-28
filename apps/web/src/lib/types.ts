// Contract DTO types (docs/planning/07-API-Contract.md section 8) used by the web app.
// Money and rates stay decimal STRINGS end-to-end in the UI.

export type Uuid = string;
export type IsoDate = string; // YYYY-MM-DD
export type Timestamp = string; // UTC ISO 8601
export type Money = string; // decimal string, never a JSON number
export type RecoveryCode = string;

export type Currency =
  | 'LKR'
  | 'USD'
  | 'EUR'
  | 'GBP'
  | 'INR'
  | 'AUD'
  | 'JPY'
  | 'SGD'
  | 'AED'
  | 'CAD';

export type DateFormat = 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY';
export type NumberFormat = '1,234.56' | '1.234,56' | '1 234,56';
export type ThemePreference = 'system' | 'light' | 'dark';

export type ErrorCode =
  | 'MALFORMED_REQUEST'
  | 'INVALID_CURSOR'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'INVALID_IDEMPOTENCY_KEY'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'ORIGIN_REJECTED'
  | 'CSRF_INVALID'
  | 'REAUTH_REQUIRED'
  | 'RESET_CANCEL_DENIED'
  | 'DEVICE_MISMATCH'
  | 'NOT_FOUND'
  | 'RATE_NOT_FOUND'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'USERNAME_TAKEN'
  | 'NAME_TAKEN'
  | 'ALREADY_REVERSED'
  | 'LINKED_REFUNDS_EXIST'
  | 'BUDGET_EXISTS'
  | 'OPENING_BALANCE_EXISTS'
  | 'ACCOUNT_NOT_EMPTY'
  | 'ACCOUNT_ARCHIVED'
  | 'CATEGORY_ARCHIVED'
  | 'TAG_ARCHIVED'
  | 'RESOURCE_IN_USE'
  | 'RESET_NOT_READY'
  | 'RESET_EXPIRED'
  | 'RESET_NOT_PENDING'
  | 'RESET_ALREADY_PENDING'
  | 'BUILT_IN_CATEGORY'
  | 'CATEGORY_IN_USE'
  | 'CATEGORY_HAS_ACTIVE_CHILDREN'
  | 'CATEGORY_PARENT_ARCHIVED'
  | 'DELETION_GRACE_ENDED'
  | 'DELETION_STATE_CONFLICT'
  | 'PURCHASE_REVERSED'
  | 'INVALID_STATE_TRANSITION'
  | 'IMMUTABLE_RECORD'
  | 'RATE_EXISTS'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'VALIDATION_FAILED'
  | 'DATE_OUT_OF_RANGE'
  | 'REFUND_EXCEEDS_REMAINING'
  | 'REFUND_BEFORE_PURCHASE'
  | 'CURRENCY_MISMATCH'
  | 'CATEGORY_KIND_MISMATCH'
  | 'CATEGORY_CYCLE'
  | 'REFUND_ORIGINAL_INVALID'
  | 'REVERSAL_ORIGINAL_INVALID'
  | 'CORRECTION_ORIGINAL_INVALID'
  | 'CORRECTION_TYPE_MISMATCH'
  | 'PROFILE_SUSPENDED'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'SERVICE_UNAVAILABLE';

export interface FieldError {
  path: string;
  code: string;
  message: string;
}

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  requestId: Uuid;
  fields?: FieldError[];
}

export interface ErrorEnvelope {
  error: ErrorBody;
}

export interface Preferences {
  dateFormat?: DateFormat;
  numberFormat?: NumberFormat;
  theme?: ThemePreference;
  defaultAccountId?: Uuid | null;
}

export interface User {
  id: Uuid;
  username: string;
  reportingCurrency: Currency;
  timeZone: string;
  preferences: Preferences;
  createdAt: Timestamp;
}

export interface DeviceReset {
  status: 'PENDING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';
  requestedAt: Timestamp;
  effectiveAt: Timestamp;
  expiresAt: Timestamp;
}

export interface SessionView {
  user: User;
  csrfToken: string;
  reauthenticatedUntil: Timestamp | null;
  expiresAt: Timestamp;
  pendingDeviceReset: DeviceReset | null;
}

export interface SignupRequest {
  username: string;
  password: string;
  adultConfirmed: true;
  termsVersion: string;
  privacyNoticeVersion: string;
  reportingCurrency?: Currency;
  timeZone?: string;
}

export interface SigninRequest {
  username: string;
  password: string;
}

export interface RecoveryRequest {
  username: string;
  recoveryCode: string;
  newPassword: string;
}

export interface SignupResult {
  user: User;
  csrfToken: string;
  recoveryCodes: RecoveryCode[];
}

export interface SigninResult {
  user: User;
  csrfToken: string;
  deletionCancelled: boolean;
  recoveryCodes: RecoveryCode[] | null;
}

export interface RecoveryCodes {
  recoveryCodes: RecoveryCode[];
}

export interface LegalVersions {
  termsVersion: string;
  privacyNoticeVersion: string;
}

export interface CurrencyItem {
  code: Currency;
  decimalPlaces: number;
}

export interface CurrencyList {
  items: CurrencyItem[];
}

export type ExportFormat = 'json' | 'csv';

export interface PrivacyRequest {
  contact: string;
  message: string;
}

export interface PrivacyRequestAccepted {
  accepted: true;
}

export interface ExportRequest {
  format: ExportFormat;
}

export interface PasswordConfirm {
  password: string;
}

export interface Reauth {
  csrfToken: string;
  reauthenticatedUntil: Timestamp;
}

export interface PasswordChange {
  currentPassword: string;
  newPassword: string;
}

export interface Rotated {
  csrfToken: string;
  recoveryCodes: RecoveryCode[];
}

export interface SessionItem {
  id: Uuid;
  current: boolean;
  createdAt: Timestamp;
  lastSeenAt: Timestamp;
  deviceName: string | null;
}

export interface SessionList {
  items: SessionItem[];
}

export interface Device {
  id: Uuid;
  name: string;
  platform: string;
  current: boolean;
  lastUsedAt: Timestamp;
  expiresAt: Timestamp;
}

export interface DeviceList {
  items: Device[];
}

export interface DeviceCreate {
  name: string;
  platform: string;
}

export interface DeviceResetComplete {
  newPassword: string;
}

export interface DeletionRequest {
  password: string;
  confirm: 'DELETE MY ACCOUNT';
}

export interface Deletion {
  requestedAt: Timestamp;
  effectiveAt: Timestamp;
}
