import type { PreparedHttpResponse } from '../common/errors/prepared-response.js';
import { REQUEST_ID_HEADER, getResponseRequestId } from '../common/request-context.js';
import type { ResponseWithLocals } from '../common/http.types.js';
import { CACHE_CONTROL_NO_STORE } from '../common/security-headers.js';
import type { StoredIdempotencyResponse } from './service.js';
import { IDEMPOTENCY_REPLAYED_HEADER } from './scopes.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The stored error envelope carries the original request's requestId. Replaying it byte-for-byte
// while keeping the header/body invariant (X-Request-Id equals error.requestId) means the replay
// response repeats that stored request ID as its X-Request-Id header. Successful DTO bodies carry
// no requestId and keep the current request's X-Request-Id.
function storedErrorRequestId(body: string | null): string | null {
  if (body === null) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const error = (parsed as { error?: unknown }).error;
    if (typeof error !== 'object' || error === null) return null;
    const requestId = (error as { requestId?: unknown }).requestId;
    return typeof requestId === 'string' && UUID_PATTERN.test(requestId) ? requestId : null;
  } catch {
    return null;
  }
}

export function buildReplayResponse(
  stored: StoredIdempotencyResponse,
  res: ResponseWithLocals,
): PreparedHttpResponse {
  const headers: Record<string, string> = {
    'Cache-Control': CACHE_CONTROL_NO_STORE,
    [IDEMPOTENCY_REPLAYED_HEADER]: 'true',
  };
  const errorRequestId = storedErrorRequestId(stored.body);
  if (errorRequestId !== null) {
    headers[REQUEST_ID_HEADER] = errorRequestId;
  } else {
    // Ensure the current request keeps a request ID header even if middleware didn't set one.
    headers[REQUEST_ID_HEADER] = getResponseRequestId(res);
  }
  return { status: stored.status, body: stored.body, headers };
}
