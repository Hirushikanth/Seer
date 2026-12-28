import {
  ERROR_CODE_STATUS,
  ERROR_DEFAULT_MESSAGES,
  type ErrorCode,
  type ErrorStatus,
} from './error-codes.js';

// Field-level validation detail in the error envelope (docs/planning/07-API-Contract.md section 4).
// field.message is always generic server-authored copy; request values are never echoed.
export interface ErrorField {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface SeerErrorOptions {
  readonly fields?: readonly ErrorField[] | undefined;
  readonly retryAfterSeconds?: number | undefined;
}

// Application-level error carrying a stable contract status, code and safe message. The global
// exception filter turns this into exactly {"error":{code,message,requestId,fields?}}.
export class SeerError extends Error {
  readonly status: ErrorStatus;
  readonly code: ErrorCode;
  readonly fields: readonly ErrorField[] | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: ErrorStatus,
    code: ErrorCode,
    message: string = ERROR_DEFAULT_MESSAGES[code],
    options: SeerErrorOptions = {},
  ) {
    super(message);
    this.name = 'SeerError';
    this.status = status;
    this.code = code;
    this.fields = options.fields;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }

  // Builds an error using the status recorded for the code in the contract table.
  static fromCode(
    code: ErrorCode,
    message: string = ERROR_DEFAULT_MESSAGES[code],
    options: SeerErrorOptions = {},
  ): SeerError {
    return new SeerError(ERROR_CODE_STATUS[code], code, message, options);
  }

  // 429 RATE_LIMITED carrying the whole-second Retry-After value
  // (docs/planning/07-API-Contract.md section 6). The filter emits the Retry-After header.
  static rateLimited(retryAfterSeconds: number, message?: string): SeerError {
    return new SeerError(429, 'RATE_LIMITED', message ?? ERROR_DEFAULT_MESSAGES.RATE_LIMITED, {
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
    });
  }
}
