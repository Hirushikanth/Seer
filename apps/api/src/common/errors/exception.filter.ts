import type { ServerResponse } from 'node:http';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ERROR_CODE_STATUS, type ErrorCode } from './error-codes.js';
import { sendErrorResponse } from './error-response.js';
import { SeerError } from './seer-error.js';
import { mapDatabaseError } from './sqlstate-map.js';
import {
  PreparedHttpResponseSignal,
  sendPreparedResponse,
} from './prepared-response.js';
import { getResponseRequestId } from '../request-context.js';

const STATUS_FALLBACK_CODES: Readonly<Record<number, ErrorCode>> = {
  400: 'MALFORMED_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'ORIGIN_REJECTED',
  404: 'NOT_FOUND',
  409: 'INVALID_STATE_TRANSITION',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_FAILED',
  423: 'PROFILE_SUSPENDED',
  429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

function seerErrorForStatus(status: number): SeerError {
  const code = STATUS_FALLBACK_CODES[status];
  if (!code) return new SeerError(500, 'INTERNAL_ERROR');
  return new SeerError(ERROR_CODE_STATUS[code], code);
}

function readHttpStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const record = error as Record<string, unknown>;
  const candidate = typeof record['status'] === 'number' ? record['status'] : record['statusCode'];
  if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599) {
    return candidate;
  }
  return null;
}

// Converts any thrown value to a contract-shaped SeerError without ever using database message
// text or unexpected exception messages in the response.
export function toSeerError(exception: unknown): SeerError {
  if (exception instanceof SeerError) return exception;
  const databaseError = mapDatabaseError(exception);
  if (databaseError) return databaseError;
  if (exception instanceof HttpException) return seerErrorForStatus(exception.getStatus());
  const status = readHttpStatus(exception);
  if (status !== null) return seerErrorForStatus(status);
  return new SeerError(500, 'INTERNAL_ERROR');
}

function describeForLog(exception: unknown): string {
  if (!(exception instanceof Error)) return `type=${typeof exception}`;
  const record = exception as unknown as Record<string, unknown>;
  const rawCode = record['code'];
  const safeCode = typeof rawCode === 'string' && /^(SE\d{3}|[0-9A-Z]{5})$/.test(rawCode) ? ` sqlstate=${rawCode}` : '';
  return `name=${exception.name}${safeCode}`;
}

// Global exception filter: emits exactly {"error":{code,message,requestId,fields?}}
// (docs/planning/07-API-Contract.md section 4). Database errors are mapped by SQLSTATE or named
// constraint only; database message text never reaches the response or the logs.
@Catch()
export class SeerExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('SeerExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<ServerResponse>();
    if (exception instanceof PreparedHttpResponseSignal) {
      sendPreparedResponse(response, exception.prepared);
      return;
    }
    const requestId = getResponseRequestId(response);
    const error = toSeerError(exception);
    if (error.status >= 500 && !(exception instanceof SeerError)) {
      // Log only the error class name and a safe SQLSTATE if present: never messages or payloads.
      this.logger.error(`requestId=${requestId} ${describeForLog(exception)}`);
    }
    sendErrorResponse(response, requestId, error);
  }
}
