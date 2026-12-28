import type { IncomingMessage, ServerResponse } from 'node:http';

// Structural HTTP types used by the platform middleware and exception filter. Using node:http
// types (rather than Express types) keeps this layer independent of the Express type packages.
export interface BodyCarrier {
  body?: unknown;
  _body?: boolean;
}

export interface RequestWithContext extends IncomingMessage, BodyCarrier {
  requestId?: string;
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
