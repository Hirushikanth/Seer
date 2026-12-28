import type { RequestWithContext } from '../common/http.types.js';
import type { IdempotencyScope } from './scopes.js';

// Per-request idempotency context attached by IdempotencyGuard after the pre-check. Controllers
// read it with requireIdempotencyContext(req) and pass the SAME object to services and to
// recordIdempotencySuccess(); the object is not to be cloned or constructed by callers.
export interface IdempotencyRequestContext {
  readonly userId: string;
  readonly scope: IdempotencyScope;
  readonly key: string;
  // SHA-256 request hash bytes (32).
  readonly requestHash: Buffer;
}

export interface IdempotentHttpRequest extends RequestWithContext {
  auth?: { readonly user: { readonly id: string } };
  idempotency?: IdempotencyRequestContext;
}

export function requireIdempotencyContext(
  req: IdempotentHttpRequest,
): IdempotencyRequestContext {
  const context = req.idempotency;
  if (context === undefined) {
    throw new Error(
      'No idempotency context: route must be decorated with @Idempotent and guarded by IdempotencyGuard',
    );
  }
  return context;
}

export interface RecordedIdempotentResponse {
  readonly status: number;
  // Canonical JSON text stored for the response, or null for 204.
  readonly body: string | null;
}

// WeakMap keyed by the exact context object so IdempotencyInterceptor can reuse the canonical
// serialization that recordIdempotencySuccess stored, guaranteeing byte-identical original and
// replay responses.
const recordedResponses = new WeakMap<IdempotencyRequestContext, RecordedIdempotentResponse>();

export function setRecordedResponse(
  context: IdempotencyRequestContext,
  response: RecordedIdempotentResponse,
): void {
  recordedResponses.set(context, response);
}

export function getRecordedResponse(
  context: IdempotencyRequestContext,
): RecordedIdempotentResponse | undefined {
  return recordedResponses.get(context);
}
