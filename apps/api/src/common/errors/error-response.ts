import type { ServerResponse } from 'node:http';
import { canonicalizeJson } from '../json-canonicalize.js';
import { REQUEST_ID_HEADER, getResponseRequestId } from '../request-context.js';
import type { ErrorField, SeerError } from './seer-error.js';
import type { ErrorCode } from './error-codes.js';

// Error envelope from docs/planning/07-API-Contract.md section 4:
// {"error":{"code","message","requestId","fields"?}}. requestId equals X-Request-Id; fields is
// present on validation failures and absent otherwise.
export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    fields?: ErrorField[];
  };
}

export function toErrorEnvelope(error: SeerError, requestId: string): ErrorEnvelope {
  const base = {
    code: error.code,
    message: error.message,
    requestId,
  };
  if (error.fields && error.fields.length > 0) {
    return { error: { ...base, fields: [...error.fields] } };
  }
  return { error: base };
}

// Writes the error envelope using only node:http response methods so it works identically for
// middleware rejections and the global exception filter. Never writes database text.
export function sendErrorResponse(
  res: ServerResponse,
  requestId: string,
  error: SeerError,
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.setHeader(REQUEST_ID_HEADER, requestId);
  if (error.retryAfterSeconds !== undefined) {
    // Whole-second Retry-After accompanies 429 (docs/planning/07-API-Contract.md section 6).
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
  }
  res.statusCode = error.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // RFC 8785 canonical serialization makes stored idempotent 4xx error bodies byte-identical on
  // replay (jsonb does not preserve JS insertion order).
  res.end(canonicalizeJson(toErrorEnvelope(error, requestId)));
}

// Convenience used by middleware that has the response but not an explicit request ID.
export function rejectWithError(res: ServerResponse, error: SeerError): void {
  sendErrorResponse(res, getResponseRequestId(res), error);
}
