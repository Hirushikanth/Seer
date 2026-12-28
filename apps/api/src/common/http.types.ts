import type { IncomingMessage, ServerResponse } from 'node:http';

// Structural HTTP types used by the platform middleware and exception filter. Using node:http
// types (rather than Express types) keeps this layer independent of the Express type packages.
export interface BodyCarrier {
  body?: unknown;
  _body?: boolean;
}

export interface RequestWithContext extends IncomingMessage, BodyCarrier {
  requestId?: string;
  // Set by createJsonBodyMiddleware for every request: true only when non-empty JSON bytes were
  // parsed into `body`. Lets idempotency hashing distinguish an absent body (zero bytes) from an
  // empty object `{}` even if a later parser would default `body` to `{}`.
  hasJsonBody?: boolean;
}

export interface ResponseWithLocals extends ServerResponse {
  locals?: Record<string, unknown>;
}

export type NextFunction = (error?: unknown) => void;

export type PlatformMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: NextFunction,
) => void;
