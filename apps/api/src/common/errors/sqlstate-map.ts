import { type ErrorCode, type ErrorStatus } from './error-codes.js';
import { SeerError } from './seer-error.js';

export interface MappedError {
  readonly status: ErrorStatus;
  readonly code: ErrorCode;
}

const INTERNAL: MappedError = { status: 500, code: 'INTERNAL_ERROR' };

// Complete SE001-SE136 mapping from docs/planning/07-API-Contract.md section 4
// ("Stable SQLSTATE mapping"). Every trigger exception in schema/seer-v0.2.sql has a stable
// SQLSTATE in this range; unlisted SE* codes and all remaining SE codes map to 500 INTERNAL_ERROR.
// Mapping is by SQLSTATE, then named constraint/index, never by message text, and the database
// error text is never placed in a response.
function expandRange(from: string, to: string): string[] {
  const start = Number(from.slice(2));
  const end = Number(to.slice(2));
  const codes: string[] = [];
  for (let n = start; n <= end; n += 1) {
    codes.push(`SE${String(n).padStart(3, '0')}`);
  }
  return codes;
}

function buildSqlStateMap(): ReadonlyMap<string, MappedError> {
  const map = new Map<string, MappedError>();
  for (let n = 1; n <= 136; n += 1) {
    map.set(`SE${String(n).padStart(3, '0')}`, INTERNAL);
  }
  const assign = (codes: readonly string[], status: ErrorStatus, code: ErrorCode): void => {
    for (const sqlstate of codes) map.set(sqlstate, { status, code });
  };

  assign(
    [
      'SE001', 'SE002', 'SE008', 'SE009', 'SE011',
      ...expandRange('SE036', 'SE038'),
      ...expandRange('SE042', 'SE044'),
      ...expandRange('SE046', 'SE049'),
      'SE054', 'SE058', 'SE060', 'SE061', 'SE066', 'SE068', 'SE071', 'SE075', 'SE093', 'SE098',
    ],
    422,
    'VALIDATION_FAILED',
  );
  assign(['SE032'], 422, 'DATE_OUT_OF_RANGE');
  assign(['SE004'], 409, 'DELETION_GRACE_ENDED');
  assign(['SE005'], 409, 'DELETION_STATE_CONFLICT');
  assign(['SE010', 'SE012'], 409, 'ACCOUNT_NOT_EMPTY');
  assign(['SE013', 'SE015'], 409, 'BUILT_IN_CATEGORY');
  assign(['SE014', 'SE026', 'SE028'], 409, 'RESOURCE_IN_USE');
  assign(['SE018'], 409, 'CATEGORY_IN_USE');
  assign(['SE019', 'SE024'], 409, 'CATEGORY_PARENT_ARCHIVED');
  assign(['SE020'], 409, 'CATEGORY_HAS_ACTIVE_CHILDREN');
  assign(['SE021', 'SE025'], 422, 'CATEGORY_CYCLE');
  assign(['SE022', 'SE099', 'SE106'], 404, 'NOT_FOUND');
  assign(['SE023', 'SE053', 'SE057', 'SE074', 'SE100'], 422, 'CATEGORY_KIND_MISMATCH');
  assign(
    [
      'SE030', 'SE031', 'SE087', 'SE088', 'SE090',
      ...expandRange('SE094', 'SE096'),
      ...expandRange('SE121', 'SE124'),
    ],
    409,
    'IMMUTABLE_RECORD',
  );
  assign(['SE035', 'SE117', 'SE118'], 409, 'INVALID_STATE_TRANSITION');
  assign(['SE039', 'SE091'], 409, 'ACCOUNT_ARCHIVED');
  assign(['SE040', 'SE092', 'SE101'], 409, 'CATEGORY_ARCHIVED');
  assign(['SE041', 'SE097'], 409, 'TAG_ARCHIVED');
  assign(['SE050'], 409, 'OPENING_BALANCE_EXISTS');
  assign(['SE076'], 422, 'REFUND_ORIGINAL_INVALID');
  assign(['SE077'], 422, 'REFUND_BEFORE_PURCHASE');
  assign(['SE078'], 409, 'PURCHASE_REVERSED');
  assign(['SE079'], 422, 'CURRENCY_MISMATCH');
  assign(['SE080'], 422, 'REFUND_EXCEEDS_REMAINING');
  assign(['SE081'], 422, 'REVERSAL_ORIGINAL_INVALID');
  assign(['SE084'], 409, 'ALREADY_REVERSED');
  assign(['SE086'], 409, 'LINKED_REFUNDS_EXIST');
  assign(['SE102'], 409, 'BUDGET_EXISTS');
  assign(['SE107'], 409, 'RESET_NOT_PENDING');
  assign(['SE108'], 409, 'RESET_NOT_READY');
  assign(['SE109'], 409, 'RESET_EXPIRED');
  assign(['SE111', 'SE113'], 401, 'UNAUTHENTICATED');
  assign(['SE112'], 403, 'RESET_CANCEL_DENIED');
  assign(['SE114'], 403, 'REAUTH_REQUIRED');
  assign(['SE125'], 422, 'CORRECTION_ORIGINAL_INVALID');
  assign(['SE128'], 422, 'CORRECTION_TYPE_MISMATCH');

  return map;
}

export const SQLSTATE_MAP: ReadonlyMap<string, MappedError> = buildSqlStateMap();

const SQLSTATE_PATTERN = /^SE\d{3}$/;

// Maps any SE* SQLSTATE. Listed codes use the contract table; unlisted SE* codes (for example
// SE999) map to 500 INTERNAL_ERROR. Returns null for non-SE values.
export function mapSqlState(sqlstate: string): MappedError | null {
  if (!SQLSTATE_PATTERN.test(sqlstate)) return null;
  return SQLSTATE_MAP.get(sqlstate) ?? INTERNAL;
}

// Named unique constraints/indexes from docs/planning/07-API-Contract.md section 4
// ("Named constraints and indexes").
export const NAMED_CONSTRAINT_MAP: Readonly<Record<string, MappedError>> = {
  users_username_lower_key: { status: 409, code: 'USERNAME_TAKEN' },
  categories_unique_name: { status: 409, code: 'NAME_TAKEN' },
  tags_unique_name: { status: 409, code: 'NAME_TAKEN' },
  one_budget: { status: 409, code: 'BUDGET_EXISTS' },
  exchange_rates_manual_key: { status: 409, code: 'RATE_EXISTS' },
  one_reversal: { status: 409, code: 'ALREADY_REVERSED' },
  one_open_device_reset: { status: 409, code: 'RESET_ALREADY_PENDING' },
};

export function mapNamedConstraint(constraint: string): MappedError | null {
  if (!Object.hasOwn(NAMED_CONSTRAINT_MAP, constraint)) return null;
  return NAMED_CONSTRAINT_MAP[constraint] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Maps a PostgreSQL driver error (or any error carrying a SQLSTATE) to a SeerError. Returns null
// when the object is not a database error. The database message/detail is deliberately ignored:
// only error.code and error.constraint are read, so database text can never reach a response.
export function mapDatabaseError(error: unknown): SeerError | null {
  if (!isRecord(error)) return null;
  const code = error['code'];
  if (typeof code !== 'string') return null;

  const seState = mapSqlState(code);
  if (seState) return new SeerError(seState.status, seState.code);

  // 23505 unique_violation: map the named constraint/index.
  if (code === '23505') {
    const constraint = error['constraint'];
    if (typeof constraint === 'string') {
      const mapped = mapNamedConstraint(constraint);
      if (mapped) return new SeerError(mapped.status, mapped.code);
    }
    return new SeerError(500, 'INTERNAL_ERROR');
  }

  // 23514 check_violation: contract section 4 maps CHECK violations to 422 VALIDATION_FAILED if
  // reached (they should be validated before the database).
  if (code === '23514') {
    return new SeerError(422, 'VALIDATION_FAILED');
  }

  // Any other PostgreSQL SQLSTATE (class 23 integrity, 42 privilege/syntax, 22 data, ...) is an
  // unexpected internal failure. Never expose error.message.
  if (/^[0-9A-Z]{5}$/.test(code)) {
    return new SeerError(500, 'INTERNAL_ERROR');
  }

  return null;
}
