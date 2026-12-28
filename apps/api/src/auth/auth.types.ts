// DTOs from docs/planning/07-API-Contract.md section 8 and internal identity types.
import type { AuditEventInput } from '../audit/index.js';
import type { ApiConfig } from '../config/index.js';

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

export interface Preferences {
  dateFormat?: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY';
  numberFormat?: '1,234.56' | '1.234,56' | '1 234,56';
  theme?: 'system' | 'light' | 'dark';
  defaultAccountId?: string | null;
}

export interface User {
  id: string;
  username: string;
  reportingCurrency: Currency;
  timeZone: string;
  preferences: Preferences;
  createdAt: string;
}

export interface LegalVersions {
  termsVersion: string;
  privacyNoticeVersion: string;
}

export interface SignupResult {
  user: User;
  csrfToken: string;
  recoveryCodes: string[];
}

export interface SigninResult {
  user: User;
  csrfToken: string;
  deletionCancelled: boolean;
  recoveryCodes: string[] | null;
}

export interface RecoveryCodes {
  recoveryCodes: string[];
}

export interface Reauth {
  csrfToken: string;
  reauthenticatedUntil: string;
}

export interface Rotated {
  csrfToken: string;
  recoveryCodes: string[];
}

export type DeviceResetStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';

export interface DeviceReset {
  status: DeviceResetStatus;
  requestedAt: string;
  effectiveAt: string;
  expiresAt: string;
}

export interface Deletion {
  requestedAt: string;
  effectiveAt: string;
}

export interface SessionView {
  user: User;
  csrfToken: string;
  reauthenticatedUntil: string | null;
  expiresAt: string;
  pendingDeviceReset: DeviceReset | null;
}

export interface SessionItem {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  deviceName: string | null;
}

export interface SessionList {
  items: SessionItem[];
}

export interface Device {
  id: string;
  name: string;
  platform: string;
  current: boolean;
  lastUsedAt: string;
  expiresAt: string;
}

export interface DeviceList {
  items: Device[];
}

export interface RequestMeta {
  readonly requestId: string;
  readonly address: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  reauthenticatedAt: Date | null;
  lastSeenAt: Date;
}

export interface SessionContext {
  session: SessionRecord;
  user: User;
  rawToken: string;
  csrfToken: string;
}

export interface DeviceRecord {
  id: string;
  userId: string;
  name: string;
  platform: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
}

export interface DeviceContext {
  device: DeviceRecord;
  user: User;
  rawToken: string;
}

export interface UserRow {
  id: string;
  username: string;
  password_hash?: string;
  reporting_currency: string;
  time_zone: string;
  preferences: unknown;
  created_at: Date;
  deletion_requested_at: Date | null;
  deletion_effective_at: Date | null;
}

export interface UserDtoRow {
  id: string;
  username: string;
  reporting_currency: string;
  time_zone: string;
  preferences: unknown;
  created_at: Date;
}

export interface SessionRow {
  id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  absolute_expires_at: Date;
  reauthenticated_at: Date | null;
  last_seen_at: Date;
  // Joined user columns for session resolution.
  username?: string;
  reporting_currency?: string;
  time_zone?: string;
  preferences?: unknown;
  user_created_at?: Date;
  deletion_requested_at?: Date | null;
  deletion_effective_at?: Date | null;
}

export interface AuditTransactionRunnerLike {
  withAuthTx<T>(fn: (client: unknown) => Promise<T>): Promise<T>;
}

// The narrow runtime port injected into identity services. The production implementation
// (DefaultIdentityRuntime) lazily constructs the lane modules from validated config and the
// role-scoped pools; unit tests substitute a deterministic fake.
export interface IdentityRuntime {
  config(): ApiConfig;
  now(): number;
  withAuthTx<T>(fn: (client: AuthQueryExecutor) => Promise<T>): Promise<T>;
  hashPassword(password: string): Promise<string>;
  verifyPassword(encodedHash: string, password: string): Promise<boolean>;
  rateLimit(targets: readonly RateLimitTargetLike[]): Promise<RateLimitDecisionLike>;
  signInDelay(username: string, address: string): Promise<SignInDelayLike>;
  recordSignInFailure(username: string, address: string): Promise<SignInFailureLike>;
  recordSignInSuccess(username: string, address: string): Promise<SignInDelayLike>;
  recoveryBlock(address: string): Promise<RecoveryCheckLike>;
  recordRecoveryFailure(username: string, address: string): Promise<RecoveryFailureLike>;
  auditWithinTx(client: AuthQueryExecutor, event: AuditEventInput): Promise<void>;
  auditBestEffort(event: AuditEventInput): Promise<void>;
  addressHash(address: string): Buffer;
}

export interface AuthQueryExecutor {
  query<R = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}


export interface RateLimitTargetLike {
  readonly rule: { readonly scope: string; readonly limit: number; readonly windowMs: number; readonly blockMs?: number | undefined };
  readonly subject: string;
}

export interface RateLimitDecisionLike {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
  readonly remaining: number;
}

export interface SignInDelayLike {
  readonly delayed: boolean;
  readonly retryAfterSeconds: number;
  readonly failedLogins: number;
}

export interface SignInFailureLike extends SignInDelayLike {
  readonly recorded: boolean;
}

export interface RecoveryCheckLike {
  readonly blocked: boolean;
  readonly retryAfterSeconds: number;
}

export interface RecoveryFailureLike extends RecoveryCheckLike {
  readonly recorded: boolean;
}
