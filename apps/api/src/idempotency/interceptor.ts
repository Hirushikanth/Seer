import {
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { from, type Observable } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import {
  SeerError,
  toErrorEnvelope,
  toSeerError,
} from '../common/errors/index.js';
import {
  PreparedHttpResponseSignal,
  type PreparedHttpResponse,
} from '../common/errors/prepared-response.js';
import type { ResponseWithLocals } from '../common/http.types.js';
import { canonicalizeJson } from '../common/json-canonicalize.js';
import { getResponseRequestId } from '../common/request-context.js';
import {
  getRecordedResponse,
  type IdempotencyRequestContext,
  type IdempotentHttpRequest,
} from './context.js';
import { buildReplayResponse } from './replay.js';
import { IdempotencyService, type IdempotencyLookupResult } from './service.js';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<IdempotentHttpRequest>();
    const res = context.switchToHttp().getResponse<ResponseWithLocals>();
    const requestContext = req.idempotency;
    if (requestContext === undefined) return next.handle();

    return next.handle().pipe(
      mergeMap(async (value: unknown) => {
        const recorded = getRecordedResponse(requestContext);
        if (recorded?.status === 204 || res.statusCode === 204) {
          return undefined;
        }
        if (recorded !== undefined && recorded.body !== null) {
          // Use the exact canonical text stored by recordIdempotencySuccess so the original and
          // replayed bodies are byte-identical.
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return recorded.body;
        }
        if (typeof value === 'string') return value;
        if (value === undefined) return value;
        const canonical = canonicalizeJson(value);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return canonical;
      }),
      catchError((error: unknown) => from(this.handleError(requestContext, res, error))),
    );
  }

  private async handleError(
    requestContext: IdempotencyRequestContext,
    res: ResponseWithLocals,
    error: unknown,
  ): Promise<never> {
    let resolution: IdempotencyLookupResult;
    try {
      resolution = await this.idempotency.resolveAfterFailure(requestContext);
    } catch {
      throw error;
    }

    if (resolution.kind === 'replay') {
      const prepared: PreparedHttpResponse = buildReplayResponse(resolution.response, res);
      throw new PreparedHttpResponseSignal(prepared);
    }
    if (resolution.kind === 'reused') {
      throw SeerError.fromCode('IDEMPOTENCY_KEY_REUSED');
    }

    const mapped = toSeerError(error);
    if (mapped.status < 400 || mapped.status > 499) {
      throw error;
    }

    const requestId = getResponseRequestId(res);
    const envelope = toErrorEnvelope(mapped, requestId) as unknown as Record<string, unknown>;
    let outcome;
    try {
      outcome = await this.idempotency.recordBusinessFailure(
        requestContext,
        mapped.status,
        envelope,
      );
    } catch {
      throw error;
    }
    if (outcome.kind === 'replay') {
      const prepared: PreparedHttpResponse = buildReplayResponse(outcome.response, res);
      throw new PreparedHttpResponseSignal(prepared);
    }
    if (outcome.kind === 'reused') {
      throw SeerError.fromCode('IDEMPOTENCY_KEY_REUSED');
    }
    // Re-throw the original error: the global exception filter emits the same canonical envelope
    // that was just stored, and the stored row makes the outcome replayable.
    throw error;
  }
}
