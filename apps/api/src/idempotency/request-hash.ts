import { createHash } from 'node:crypto';
import type { RequestWithContext } from '../common/http.types.js';
import { canonicalizeJson } from '../common/json-canonicalize.js';

// Request hash for idempotency (docs/planning/07-API-Contract.md section 5 "Scope and request
// hash"): SHA-256 over UTF-8 of the canonical request:
//
//   UPPERCASE_METHOD + "\n" + exact_request_path + "\n" + canonical_body
//
// The canonical body is RFC 8785 canonical JSON; an absent body contributes zero bytes after the
// second newline (so it differs from an empty object, whose canonical body is "{}"). The two
// newlines are unambiguous separators between components (documented decision: the contract
// names method, path and canonical body without prescribing a delimiter; fixed separators avoid
// method/path/body boundary collisions). Starred endpoints take no query string; only the exact
// path component is hashed.
//
// Throws JsonCanonicalizeError for non-integer numbers, unsupported values or invalid strings;
// the idempotency guard converts that to 422 VALIDATION_FAILED.

export interface RequestHashInput {
  readonly method: string;
  readonly path: string;
  // Parsed JSON body, or undefined when the request has no body bytes.
  readonly body?: unknown;
}

export function canonicalRequestBody(body: unknown): string {
  return body === undefined ? '' : canonicalizeJson(body);
}

export function computeRequestHash(input: RequestHashInput): Buffer {
  const method = input.method.toUpperCase();
  const bodyText = canonicalRequestBody(input.body);
  const preimage = `${method}\n${input.path}\n${bodyText}`;
  return createHash('sha256').update(preimage, 'utf8').digest();
}

export interface RequestWithIdempotencyPath extends RequestWithContext {
  originalUrl?: string | undefined;
  url?: string | undefined;
  method?: string | undefined;
}

export function exactRequestPath(req: RequestWithIdempotencyPath): string {
  const raw = req.originalUrl ?? req.url ?? '/';
  const queryIndex = raw.indexOf('?');
  return queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
}

// Uses the hasJsonBody marker set by createJsonBodyMiddleware so an absent body is distinct from
// an empty object even if another parser defaults req.body to {}. Without the marker (unit tests
// constructing requests directly), an undefined body is absent and any other value is present.
export function requestBodyForHash(req: RequestWithIdempotencyPath): unknown {
  if (req.hasJsonBody === false) return undefined;
  if (req.hasJsonBody === true) return req.body;
  return req.body;
}

export function computeRequestHashFromRequest(req: RequestWithIdempotencyPath): Buffer {
  return computeRequestHash({
    method: req.method ?? 'GET',
    path: exactRequestPath(req),
    body: requestBodyForHash(req),
  });
}
