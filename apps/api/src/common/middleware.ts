import type { IncomingHttpHeaders } from 'node:http';
import { SeerError } from './errors/seer-error.js';
import { rejectWithError } from './errors/error-response.js';
import type { PlatformMiddleware, RequestWithContext } from './http.types.js';
import { buildSecurityHeaders, type SecurityHeaderOptions } from './security-headers.js';

// Platform security middleware: JSON body limit / content type, same-origin enforcement and the
// browser security headers. Rules are normatively defined in docs/planning/07-API-Contract.md
// section 1 and section 3 (Origin/CSRF) and docs/planning/03-System-Architecture.md section 7.2.
export const MAX_JSON_BODY_BYTES = 32 * 1024;

const UNSAFE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BODY_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isUnsafeMethod(method: string | undefined): boolean {
  return UNSAFE_METHODS.has((method ?? 'GET').toUpperCase());
}

// Requests with a body must send Content-Type: application/json (parameters such as charset are
// allowed); the +json suffix is intentionally not accepted for request bodies.
export function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

// Exact match against the configured app origin. There is no Referer fallback
// (docs/planning/07-API-Contract.md section 3 "CSRF and Origin").
export function isOriginAllowed(
  origin: string | string[] | undefined,
  allowedOrigin: string,
): boolean {
  return typeof origin === 'string' && origin === allowedOrigin;
}

export function normalizeAppOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`APP_ORIGIN must be an absolute http(s) URL (got "${raw}")`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`APP_ORIGIN must be an absolute http(s) URL (got "${raw}")`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('APP_ORIGIN must not include credentials');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`APP_ORIGIN must be an origin without path, query or fragment (got "${raw}")`);
  }
  return url.origin;
}

// Browser policy headers on every response, including errors. CSP runs report-only while
// CSP_REPORT_ONLY is true (default), then enforced when false.
export function createSecurityHeadersMiddleware(
  options: SecurityHeaderOptions,
): PlatformMiddleware {
  const headers = buildSecurityHeaders(options);
  return (_req, res, next) => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    next();
  };
}

// Every unsafe method (POST/PUT/PATCH/DELETE), including public, auth and device requests,
// requires Origin equal to the configured app origin; otherwise 403 ORIGIN_REJECTED before any
// controller logic runs.
export function createOriginGuardMiddleware(allowedOrigin: string): PlatformMiddleware {
  return (req, res, next) => {
    if (!isUnsafeMethod(req.method)) {
      next();
      return;
    }
    if (isOriginAllowed(req.headers.origin, allowedOrigin)) {
      next();
      return;
    }
    req.resume();
    rejectWithError(res, new SeerError(403, 'ORIGIN_REJECTED'));
  };
}

function firstHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

// Enforces the 32 KB JSON body limit (413 PAYLOAD_TOO_LARGE), requires application/json for
// body-bearing requests (415 UNSUPPORTED_MEDIA_TYPE) and parses JSON itself so malformed JSON
// returns the contract envelope (400 MALFORMED_REQUEST). Registered before Nest's body parser;
// setting req._body makes the later Express parser skip the already-parsed body.
export function createJsonBodyMiddleware(maxBytes: number = MAX_JSON_BODY_BYTES): PlatformMiddleware {
  return (req, res, next) => {
    const request = req as RequestWithContext;
    request.hasJsonBody = false;
    const method = (req.method ?? 'GET').toUpperCase();
    const contentLengthRaw = firstHeader(req.headers, 'content-length');
    const trimmedLength = contentLengthRaw?.trim();
    const contentLength =
      trimmedLength !== undefined && /^\d+$/.test(trimmedLength)
        ? Number(trimmedLength)
        : Number.NaN;
    const transferEncoding = firstHeader(req.headers, 'transfer-encoding');
    const contentType = firstHeader(req.headers, 'content-type');
    const hasDeclaredBody =
      (Number.isFinite(contentLength) && contentLength > 0) ||
      (transferEncoding !== undefined && transferEncoding.trim() !== '');

    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      req.resume();
      rejectWithError(res, new SeerError(413, 'PAYLOAD_TOO_LARGE'));
      return;
    }
    if (hasDeclaredBody && !isJsonContentType(contentType)) {
      req.resume();
      rejectWithError(res, new SeerError(415, 'UNSUPPORTED_MEDIA_TYPE'));
      return;
    }
    if (!BODY_METHODS.has(method) || !isJsonContentType(contentType)) {
      next();
      return;
    }

    let chunks: Buffer[] = [];
    let total = 0;
    let finished = false;

    const fail = (error: SeerError): void => {
      if (finished) return;
      finished = true;
      chunks = [];
      rejectWithError(res, error);
      req.resume();
    };

    req.on('data', (chunk: Buffer | string) => {
      if (finished) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        fail(new SeerError(413, 'PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (finished) return;
      finished = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      chunks = [];
      let parsed: unknown;
      if (raw.length === 0) {
        parsed = {};
      } else {
        try {
          parsed = JSON.parse(raw) as unknown;
        } catch {
          rejectWithError(res, new SeerError(400, 'MALFORMED_REQUEST'));
          return;
        }
      }
      request.body = parsed;
      request._body = true;
      request.hasJsonBody = raw.length > 0;
      next();
    });
    req.on('error', () => {
      fail(new SeerError(400, 'MALFORMED_REQUEST'));
    });
  };
}
