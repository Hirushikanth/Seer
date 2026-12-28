import type { QueryExecutor } from '../db/database-pools.js';
import { canonicalizeJson } from '../common/json-canonicalize.js';
import {
  setRecordedResponse,
  type IdempotencyRequestContext,
} from './context.js';
import { IDEMPOTENCY_KEY_PATTERN, isIdempotencyScope } from './scopes.js';

// Stored response body cap from the schema check on idempotency_keys.response_body
// (pg_column_size(response_body) <= 16384). Checked against PostgreSQL itself for exact parity.
export const MAX_STORED_RESPONSE_BYTES = 16384;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type IdempotencyRecordErrorCode =
  | 'INVALID_CONTEXT'
  | 'INVALID_STATUS'
  | 'INVALID_BODY'
  | 'INVALID_RESOURCE_ID'
  | 'RESPONSE_TOO_LARGE';

export class IdempotencyRecordError extends Error {
  readonly code: IdempotencyRecordErrorCode;

  constructor(code: IdempotencyRecordErrorCode, message: string) {
    super(message);
    this.name = 'IdempotencyRecordError';
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function assertValidIdempotencyContext(context: IdempotencyRequestContext): void {
  if (!UUID_PATTERN.test(context.userId)) {
    throw new IdempotencyRecordError('INVALID_CONTEXT', 'Idempotency userId must be a UUID');
  }
  if (!isIdempotencyScope(context.scope)) {
    throw new IdempotencyRecordError('INVALID_CONTEXT', 'Unknown idempotency scope');
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(context.key)) {
    throw new IdempotencyRecordError('INVALID_CONTEXT', 'Invalid idempotency key');
  }
  if (!Buffer.isBuffer(context.requestHash) || context.requestHash.length !== 32) {
    throw new IdempotencyRecordError(
      'INVALID_CONTEXT',
      'Idempotency requestHash must be a 32-byte SHA-256 digest',
    );
  }
}

async function serializedObjectWithinCap(
  client: QueryExecutor,
  body: unknown,
): Promise<string> {
  if (!isPlainObject(body)) {
    throw new IdempotencyRecordError(
      'INVALID_BODY',
      'Stored idempotency response bodies must be JSON objects',
    );
  }
  const canonical = canonicalizeJson(body);
  const sizeResult = await client.query<{ size: number | null }>(
    'SELECT pg_column_size($1::jsonb)::int AS size',
    [canonical],
  );
  const size = sizeResult.rows[0]?.size ?? null;
  if (size === null || size > MAX_STORED_RESPONSE_BYTES) {
    throw new IdempotencyRecordError(
      'RESPONSE_TOO_LARGE',
      `Stored idempotency response body exceeds ${String(MAX_STORED_RESPONSE_BYTES)} bytes`,
    );
  }
  return canonical;
}

const INSERT_IDEMPOTENCY_SQL = `INSERT INTO idempotency_keys
  (user_id, scope, key, request_hash, response_status, resource_id, response_body,
   created_at, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now(), now() + interval '7 days')`;

async function insertRow(
  client: QueryExecutor,
  context: IdempotencyRequestContext,
  status: number,
  canonicalBody: string | null,
  resourceId: string | null,
): Promise<void> {
  assertValidIdempotencyContext(context);
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    throw new IdempotencyRecordError('INVALID_STATUS', 'Invalid stored response status');
  }
  if (resourceId !== null && !UUID_PATTERN.test(resourceId)) {
    throw new IdempotencyRecordError('INVALID_RESOURCE_ID', 'resourceId must be a UUID');
  }
  await client.query(INSERT_IDEMPOTENCY_SQL, [
    context.userId,
    context.scope,
    context.key,
    context.requestHash,
    status,
    resourceId,
    canonicalBody,
  ]);
}

export interface IdempotencySuccessResult {
  // 2xx status the business handler will return.
  readonly status: number;
  // JSON object returned to the client; null (or omitted) only for 204.
  readonly body?: Record<string, unknown> | null;
  // Created or affected resource UUID (for corrections, the correction ID).
  readonly resourceId?: string | null;
}

// Caller invokes this as the LAST statement of its business transaction (after all business
// writes and audit events), passing the open app_user transaction client. It validates and
// canonicalizes the response body, checks the 16 KB stored-body cap against PostgreSQL, and
// inserts the idempotency key row. A primary-key conflict on (user_id, scope, key) rolls back
// the caller's transaction; IdempotencyInterceptor then reads the winner and replays or returns
// 409 IDEMPOTENCY_KEY_REUSED. Throws IdempotencyRecordError/JsonCanonicalizeError for invalid
// responses (rolls back the business transaction and becomes 500 INTERNAL_ERROR).
export async function recordIdempotencySuccess(
  client: QueryExecutor,
  context: IdempotencyRequestContext,
  result: IdempotencySuccessResult,
): Promise<void> {
  assertValidIdempotencyContext(context);
  if (
    !Number.isInteger(result.status) ||
    result.status < 200 ||
    result.status > 299
  ) {
    throw new IdempotencyRecordError('INVALID_STATUS', 'Success status must be 2xx');
  }
  const resourceId = result.resourceId ?? null;
  if (result.status === 204) {
    if (result.body !== undefined && result.body !== null) {
      throw new IdempotencyRecordError('INVALID_BODY', '204 responses must not store a body');
    }
    await insertRow(client, context, 204, null, resourceId);
    setRecordedResponse(context, { status: 204, body: null });
    return;
  }
  const body = result.body;
  if (body === undefined || body === null) {
    throw new IdempotencyRecordError(
      'INVALID_BODY',
      'Non-204 idempotent responses must store a JSON object body',
    );
  }
  const canonical = await serializedObjectWithinCap(client, body);
  await insertRow(client, context, result.status, canonical, resourceId);
  setRecordedResponse(context, { status: result.status, body: canonical });
}

// Used by IdempotencyService for 4xx business failures in a small separate transaction after the
// business transaction rolled back.
export async function recordIdempotencyFailure(
  client: QueryExecutor,
  context: IdempotencyRequestContext,
  status: number,
  errorBody: Record<string, unknown>,
): Promise<void> {
  assertValidIdempotencyContext(context);
  if (!Number.isInteger(status) || status < 400 || status > 499) {
    throw new IdempotencyRecordError('INVALID_STATUS', 'Business failure status must be 4xx');
  }
  const canonical = await serializedObjectWithinCap(client, errorBody);
  await insertRow(client, context, status, canonical, null);
}
