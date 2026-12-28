// Audit event registry and metadata allow-list mirrored from schema/seer-v0.2.sql
// (docs/planning/03-System-Architecture.md section 7.6 "Audit coverage and metadata").
// The schema tables are audit_event_types(action, target_type) and audit_metadata_keys(key);
// audit_events has a composite foreign key to (action, target_type), so an unregistered pair is
// rejected by the database as well. Values allowed in metadata are string, number, boolean or
// null, with strings at most 100 characters and the whole object at most 2048 bytes.

export const AUDIT_METADATA_KEYS = [
  'reason_code',
  'scope',
  'result_code',
  'rate_limit_scope',
  'privacy_notice_version',
  'method',
  'count',
] as const;

export type AuditMetadataKey = (typeof AUDIT_METADATA_KEYS)[number];
export type AuditMetadataValue = string | number | boolean | null;
export type AuditMetadata = Partial<Record<AuditMetadataKey, AuditMetadataValue>>;

export const AUDIT_OUTCOMES = ['SUCCESS', 'FAILURE', 'DENIED'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

// All 50 (action, target_type) pairs seeded into audit_event_types.
export const SEEDED_AUDIT_EVENT_TYPES = {
  'auth.signup': 'user',
  'auth.signin.success': 'session',
  'auth.signin.failure': 'user',
  'auth.signin.delayed': 'user',
  'auth.signout': 'session',
  'auth.password.change': 'user',
  'auth.password.reauth.failure': 'session',
  'auth.recovery_code.use': 'user',
  'auth.recovery_code.regenerate': 'user',
  'auth.recovery_code.failure': 'user',
  'auth.trusted_device.create': 'trusted_device',
  'auth.trusted_device.revoke': 'trusted_device',
  'auth.device_reset.request': 'device_reset_request',
  'auth.device_reset.cancel': 'device_reset_request',
  'auth.device_reset.complete': 'device_reset_request',
  'auth.device_reset.expire': 'device_reset_request',
  'auth.session.revoke': 'session',
  'auth.session.expire': 'session',
  'ledger.account.create': 'account',
  'ledger.account.update': 'account',
  'ledger.account.archive': 'account',
  'ledger.account.delete': 'account',
  'ledger.category.create': 'category',
  'ledger.category.update': 'category',
  'ledger.category.archive': 'category',
  'ledger.category.delete': 'category',
  'ledger.tag.create': 'tag',
  'ledger.tag.update': 'tag',
  'ledger.tag.archive': 'tag',
  'ledger.tag.delete': 'tag',
  'ledger.transaction.post': 'transaction',
  'ledger.transaction.correct': 'transaction',
  'ledger.transaction.refund': 'transaction',
  'ledger.draft.create': 'transaction_draft',
  'ledger.draft.update': 'transaction_draft',
  'ledger.draft.delete': 'transaction_draft',
  'ledger.draft.post': 'transaction_draft',
  'budget.create': 'budget',
  'budget.update': 'budget',
  'budget.delete': 'budget',
  'rate.manual.create': 'exchange_rate',
  'rate.manual.delete': 'exchange_rate',
  'privacy.export': 'user',
  'privacy.deletion.request': 'user',
  'privacy.deletion.cancel': 'user',
  'privacy.erasure.complete': 'erasure_job',
  'privacy.request.submit': 'privacy_request',
  'ops.break_glass.access': 'user',
  'ops.job.failure': 'job_run',
  'ops.backup.restore': 'erasure_job',
} as const;

export type AuditAction = keyof typeof SEEDED_AUDIT_EVENT_TYPES;
export type AuditTargetType = (typeof SEEDED_AUDIT_EVENT_TYPES)[AuditAction];

export interface AuditEventType {
  readonly action: AuditAction;
  readonly targetType: AuditTargetType;
}

function eventType<A extends AuditAction>(action: A): { readonly action: A; readonly targetType: (typeof SEEDED_AUDIT_EVENT_TYPES)[A] } {
  return { action, targetType: SEEDED_AUDIT_EVENT_TYPES[action] };
}

// Named constants for the identity-related seeded keys: the architecture "Identity" coverage row
// (auth.signup, auth.signin.success/failure/delayed, auth.signout, auth.password.change,
// auth.password.reauth.failure, auth.recovery_code.use/regenerate/failure) plus the
// "Devices and sessions" row (trusted devices, device reset, session revoke/expire), which are
// also all auth.* keys in the seed data.
export const IDENTITY_AUDIT_EVENT_TYPES = {
  AUTH_SIGNUP: eventType('auth.signup'),
  AUTH_SIGNIN_SUCCESS: eventType('auth.signin.success'),
  AUTH_SIGNIN_FAILURE: eventType('auth.signin.failure'),
  AUTH_SIGNIN_DELAYED: eventType('auth.signin.delayed'),
  AUTH_SIGNOUT: eventType('auth.signout'),
  AUTH_PASSWORD_CHANGE: eventType('auth.password.change'),
  AUTH_PASSWORD_REAUTH_FAILURE: eventType('auth.password.reauth.failure'),
  AUTH_RECOVERY_CODE_USE: eventType('auth.recovery_code.use'),
  AUTH_RECOVERY_CODE_REGENERATE: eventType('auth.recovery_code.regenerate'),
  AUTH_RECOVERY_CODE_FAILURE: eventType('auth.recovery_code.failure'),
  AUTH_TRUSTED_DEVICE_CREATE: eventType('auth.trusted_device.create'),
  AUTH_TRUSTED_DEVICE_REVOKE: eventType('auth.trusted_device.revoke'),
  AUTH_DEVICE_RESET_REQUEST: eventType('auth.device_reset.request'),
  AUTH_DEVICE_RESET_CANCEL: eventType('auth.device_reset.cancel'),
  AUTH_DEVICE_RESET_COMPLETE: eventType('auth.device_reset.complete'),
  AUTH_DEVICE_RESET_EXPIRE: eventType('auth.device_reset.expire'),
  AUTH_SESSION_REVOKE: eventType('auth.session.revoke'),
  AUTH_SESSION_EXPIRE: eventType('auth.session.expire'),
} as const;

// Named constants for the registered ledger/budget/rate audit event types (schema
// audit_event_types seed and architecture section 7.6 coverage matrix). The schema has no
// dedicated unarchive actions or ledger.tag.unarchive; callers must never invent pairs because
// audit_events has a composite foreign key to audit_event_types.
export const LEDGER_AUDIT_EVENT_TYPES = {
  ACCOUNT_CREATE: eventType('ledger.account.create'),
  ACCOUNT_UPDATE: eventType('ledger.account.update'),
  ACCOUNT_ARCHIVE: eventType('ledger.account.archive'),
  ACCOUNT_DELETE: eventType('ledger.account.delete'),
  CATEGORY_CREATE: eventType('ledger.category.create'),
  CATEGORY_UPDATE: eventType('ledger.category.update'),
  CATEGORY_ARCHIVE: eventType('ledger.category.archive'),
  CATEGORY_DELETE: eventType('ledger.category.delete'),
  TAG_CREATE: eventType('ledger.tag.create'),
  TAG_UPDATE: eventType('ledger.tag.update'),
  TAG_ARCHIVE: eventType('ledger.tag.archive'),
  TAG_DELETE: eventType('ledger.tag.delete'),
  TRANSACTION_POST: eventType('ledger.transaction.post'),
  TRANSACTION_REFUND: eventType('ledger.transaction.refund'),
  TRANSACTION_CORRECT: eventType('ledger.transaction.correct'),
  DRAFT_CREATE: eventType('ledger.draft.create'),
  DRAFT_UPDATE: eventType('ledger.draft.update'),
  DRAFT_DELETE: eventType('ledger.draft.delete'),
  DRAFT_POST: eventType('ledger.draft.post'),
  BUDGET_CREATE: eventType('budget.create'),
  BUDGET_UPDATE: eventType('budget.update'),
  BUDGET_DELETE: eventType('budget.delete'),
  RATE_MANUAL_CREATE: eventType('rate.manual.create'),
  RATE_MANUAL_DELETE: eventType('rate.manual.delete'),
} as const;

export function isSeededAuditEventType(
  action: string,
  targetType: string,
): action is AuditAction {
  if (!Object.hasOwn(SEEDED_AUDIT_EVENT_TYPES, action)) return false;
  return SEEDED_AUDIT_EVENT_TYPES[action as AuditAction] === targetType;
}

export function isAuditMetadataKey(key: string): key is AuditMetadataKey {
  return (AUDIT_METADATA_KEYS as readonly string[]).includes(key);
}

// Mirrors the guard_audit trigger rules so invalid events fail before touching the database
// (withinTx failures then roll back the enclosing transaction).
export function validateAuditMetadata(metadata: AuditMetadata | undefined): void {
  if (metadata === undefined) return;
  for (const [key, value] of Object.entries(metadata)) {
    if (!isAuditMetadataKey(key)) {
      throw new Error(`Audit metadata key is not allow-listed: ${key}`);
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new Error(`Audit metadata value for ${key} must be finite`);
      }
      continue;
    }
    if (typeof value === 'string') {
      if (value.length > 100) {
        throw new Error(`Audit metadata value for ${key} exceeds 100 characters`);
      }
      continue;
    }
    throw new Error(`Audit metadata value for ${key} must be a string, number, boolean or null`);
  }
  const serialized = JSON.stringify(metadata);
  if (Buffer.byteLength(serialized, 'utf8') > 2048) {
    throw new Error('Audit metadata exceeds 2048 bytes');
  }
}
