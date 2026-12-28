import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { PlatformMiddleware, RequestWithContext, ResponseWithLocals } from './http.types.js';

// Every response carries X-Request-Id (UUID), and error bodies repeat it as requestId
// (docs/planning/07-API-Contract.md section 1 "Tracing" and section 4). The ID is always
// server-generated so a client cannot collide or inject request IDs.
export const REQUEST_ID_HEADER = 'X-Request-Id';

export function generateRequestId(): string {
  return randomUUID();
}

export function getResponseRequestId(res: ServerResponse): string {
  const existing = res.getHeader(REQUEST_ID_HEADER);
  if (typeof existing === 'string' && existing.length > 0) return existing;
  const generated = generateRequestId();
  if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, generated);
  return generated;
}

export function createRequestContextMiddleware(): PlatformMiddleware {
  return (req, res, next) => {
    const requestId = generateRequestId();
    const request = req as RequestWithContext;
    request.requestId = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);
    const response = res as ResponseWithLocals;
    if (response.locals && typeof response.locals === 'object') {
      response.locals['requestId'] = requestId;
    }
    next();
  };
}
