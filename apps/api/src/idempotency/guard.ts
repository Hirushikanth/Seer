import {
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { IncomingHttpHeaders } from 'node:http';
import { SeerError } from '../common/errors/index.js';
import {
  PreparedHttpResponseSignal,
  type PreparedHttpResponse,
} from '../common/errors/prepared-response.js';
import type { ResponseWithLocals } from '../common/http.types.js';
import { JsonCanonicalizeError } from '../common/json-canonicalize.js';
import type { IdempotentHttpRequest } from './context.js';
import { IDEMPOTENT_SCOPE_METADATA } from './metadata.js';
import { buildReplayResponse } from './replay.js';
import { computeRequestHashFromRequest } from './request-hash.js';
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  type IdempotencyScope,
} from './scopes.js';
import { IdempotencyService } from './service.js';

function readIdempotencyKey(headers: IncomingHttpHeaders): string {
  const raw = headers[IDEMPOTENCY_KEY_HEADER.toLowerCase()];
  if (raw === undefined) {
    throw SeerError.fromCode('IDEMPOTENCY_KEY_REQUIRED');
  }
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw SeerError.fromCode('INVALID_IDEMPOTENCY_KEY');
  }
  return raw;
}

function requestHashValidationError(error: JsonCanonicalizeError): SeerError {
  const message =
    error.kind === 'NON_INTEGER_NUMBER'
      ? 'Only integer numbers are allowed in request bodies.'
      : 'The request body is not a valid JSON value.';
  const code =
    error.kind === 'NON_INTEGER_NUMBER'
      ? 'INVALID_NUMBER'
      : error.kind === 'INVALID_STRING'
        ? 'INVALID_STRING'
        : 'INVALID_VALUE';
  return new SeerError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
    fields: [{ path: 'body', code, message }],
  });
}

// Guard enforcing the Idempotency-Key protocol before any business work runs:
// (a) requires a syntactically valid key, (b) checks (user_id, scope, key) under app_user,
// replays an unexpired matching row, returns 409 on a different hash, and deletes an expired row
// before reusing the key. Must run after SessionGuard (the @Idempotent decorator orders both).
@Injectable()
export class IdempotencyGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<IdempotentHttpRequest>();
    const res = context.switchToHttp().getResponse<ResponseWithLocals>();
    const scope = this.reflector.get<IdempotencyScope | undefined>(
      IDEMPOTENT_SCOPE_METADATA,
      context.getHandler(),
    );
    if (scope === undefined) {
      throw new Error('IdempotencyGuard requires the @Idempotent(scope) decorator');
    }
    const key = readIdempotencyKey(req.headers);
    const userId = req.auth?.user.id;
    if (userId === undefined) {
      throw SeerError.fromCode('UNAUTHENTICATED');
    }

    let requestHash: Buffer;
    try {
      requestHash = computeRequestHashFromRequest(req);
    } catch (error) {
      if (error instanceof JsonCanonicalizeError) {
        throw requestHashValidationError(error);
      }
      throw error;
    }

    const requestContext = { userId, scope, key, requestHash };
    const lookup = await this.idempotency.precheck(requestContext);
    if (lookup.kind === 'reused') {
      throw SeerError.fromCode('IDEMPOTENCY_KEY_REUSED');
    }
    if (lookup.kind === 'replay') {
      const prepared: PreparedHttpResponse = buildReplayResponse(lookup.response, res);
      throw new PreparedHttpResponseSignal(prepared);
    }
    req.idempotency = requestContext;
    return true;
  }
}
