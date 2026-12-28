// Same-origin API client for /api/v1 (docs/planning/07-API-Contract.md sections 1, 3, 4, 5).
// - credentials: 'same-origin' so the __Host-seer_session cookie travels with every call.
// - Origin is set by the browser; this client never fabricates it.
// - Unsafe methods send X-CSRF-Token from the session bootstrap (setCsrfToken).
// - Error envelopes are parsed into a typed ApiError (code, message, fields, requestId,
//   Retry-After, Idempotency-Replayed).
// - 401 UNAUTHENTICATED emits 'session-expired'; 423 emits 'suspended'.
import type { ErrorCode, ErrorEnvelope, FieldError } from './types';

export const API_BASE_PATH = '/api/v1';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type ApiErrorCode = ErrorCode | 'NETWORK_ERROR';

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  readonly query?: QueryParams;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  readonly headers?: Record<string, string>;
  /** Auth/recovery screens set this so their 401/423 stay inline instead of changing app state. */
  readonly skipSessionEvents?: boolean;
}

export interface IdempotentRequestOptions extends RequestOptions {
  /**
   * Reuse the key returned by a previous attempt when retrying the SAME submission (network
   * failure or 5xx). Omit it and the helper generates a fresh key for a new submission attempt.
   */
  readonly idempotencyKey?: string;
}

export interface IdempotentResult<T> {
  readonly data: T;
  readonly idempotencyKey: string;
  /** True when the server replayed a stored response (Idempotency-Replayed: true). */
  readonly replayed: boolean;
}

// --- ApiError ------------------------------------------------------------------------------

export interface ApiErrorInit {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly fields?: readonly FieldError[];
  readonly requestId?: string | null;
  readonly retryAfterSeconds?: number | null;
  readonly replayed?: boolean;
  /**
   * Idempotency-Key sent with an idempotent helper request. Present on failures too so a
   * caller can retry the SAME submission with the SAME key.
   */
  readonly idempotencyKey?: string | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly fields: readonly FieldError[];
  readonly requestId: string | null;
  readonly retryAfterSeconds: number | null;
  readonly replayed: boolean;
  readonly idempotencyKey: string | null;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.fields = init.fields ?? [];
    this.requestId = init.requestId ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    this.replayed = init.replayed ?? false;
    this.idempotencyKey = init.idempotencyKey ?? null;
  }

  /** First message for a field path from the validation envelope, or null. */
  fieldError(path: string): string | null {
    return this.fields.find((field) => field.path === path)?.message ?? null;
  }

  fieldErrors(path: string): readonly FieldError[] {
    return this.fields.filter((field) => field.path === path);
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export function apiErrorMessage(
  error: unknown,
  fallback = 'Something went wrong. Please try again.',
): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  if (typeof error === 'string' && error !== '') return error;
  return fallback;
}

export function apiErrorRequestId(error: unknown): string | null {
  return error instanceof ApiError ? error.requestId : null;
}

/** Reads a field-level validation message from an ApiError (path e.g. "username"). */
export function fieldErrorFor(error: unknown, path: string): string | null {
  return error instanceof ApiError ? error.fieldError(path) : null;
}

/** Human-readable Retry-After text for a 429 response. */
export function describeRateLimit(error: ApiError): string {
  const seconds = error.retryAfterSeconds;
  if (seconds === null) return 'Too many requests. Please wait a moment and try again.';
  return `Too many requests. Try again in ${String(seconds)} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

// --- CSRF token state ----------------------------------------------------------------------

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

// --- Session events ------------------------------------------------------------------------

export type ApiEvent = 'session-expired' | 'suspended';

const listeners: Record<ApiEvent, Set<() => void>> = {
  'session-expired': new Set(),
  suspended: new Set(),
};

/** Subscribe to 401 UNAUTHENTICATED ('session-expired') or 423 ('suspended') events. */
export function onApiEvent(event: ApiEvent, listener: () => void): () => void {
  listeners[event].add(listener);
  return () => {
    listeners[event].delete(listener);
  };
}

function emitApiEvent(event: ApiEvent): void {
  for (const listener of [...listeners[event]]) listener();
}

// --- Idempotency keys ----------------------------------------------------------------------

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

// 24 random bytes -> 32 base64url characters, inside the contract's 16-128 URL-safe range.
export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// --- Request plumbing ----------------------------------------------------------------------

const UNSAFE_METHODS: ReadonlySet<HttpMethod> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function buildUrl(path: string, query?: QueryParams): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  let url = `${API_BASE_PATH}${normalized}`;
  if (query !== undefined) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      params.append(key, String(value));
    }
    const serialized = params.toString();
    if (serialized !== '') url += `?${serialized}`;
  }
  return url;
}

function parseRetryAfter(header: string | null): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function fallbackCodeForStatus(status: number): ApiErrorCode {
  switch (status) {
    case 400:
      return 'MALFORMED_REQUEST';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'ORIGIN_REJECTED';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'INVALID_STATE_TRANSITION';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 415:
      return 'UNSUPPORTED_MEDIA_TYPE';
    case 422:
      return 'VALIDATION_FAILED';
    case 423:
      return 'PROFILE_SUSPENDED';
    case 429:
      return 'RATE_LIMITED';
    case 503:
      return 'SERVICE_UNAVAILABLE';
    default:
      return 'INTERNAL_ERROR';
  }
}

function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const envelope = (value as { error?: unknown }).error;
  if (typeof envelope !== 'object' || envelope === null) return false;
  const body = envelope as { code?: unknown; message?: unknown; requestId?: unknown };
  return typeof body.code === 'string' && typeof body.message === 'string';
}

async function toApiError(response: Response, replayed: boolean): Promise<ApiError> {
  let parsed: unknown;
  try {
    const text = await response.text();
    parsed = text === '' ? null : (JSON.parse(text) as unknown);
  } catch {
    parsed = null;
  }
  const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'));
  const headerRequestId = response.headers.get('X-Request-Id');
  if (isErrorEnvelope(parsed)) {
    const body = parsed.error;
    return new ApiError({
      status: response.status,
      code: body.code,
      message: body.message,
      fields: Array.isArray(body.fields) ? body.fields : [],
      requestId: typeof body.requestId === 'string' ? body.requestId : headerRequestId,
      retryAfterSeconds,
      replayed,
    });
  }
  return new ApiError({
    status: response.status,
    code: fallbackCodeForStatus(response.status),
    message: `Request failed with status ${String(response.status)}.`,
    requestId: headerRequestId,
    retryAfterSeconds,
    replayed,
  });
}

async function parseSuccessBody<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (text === '') return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return JSON.parse(text) as T;
  return text as unknown as T;
}

function isAbortError(cause: unknown): boolean {
  return cause instanceof DOMException && cause.name === 'AbortError';
}

interface SendResult<T> {
  readonly data: T;
  readonly response: Response;
}

async function request(
  method: HttpMethod,
  path: string,
  options: RequestOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  const init: RequestInit = { method, credentials: 'same-origin', headers };
  if (options.signal !== undefined) init.signal = options.signal;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  if (UNSAFE_METHODS.has(method) && csrfToken !== null) {
    headers['X-CSRF-Token'] = csrfToken;
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), init);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Unable to reach the server. Check your connection and try again.',
    });
  }

  const replayed = response.headers.get('Idempotency-Replayed') === 'true';
  if (!response.ok) {
    const error = await toApiError(response, replayed);
    if (options.skipSessionEvents !== true) {
      if (error.status === 401 && error.code === 'UNAUTHENTICATED') emitApiEvent('session-expired');
      if (error.status === 423) emitApiEvent('suspended');
    }
    throw error;
  }
  return response;
}

async function send<T>(
  method: HttpMethod,
  path: string,
  options: RequestOptions = {},
): Promise<SendResult<T>> {
  const response = await request(method, path, options);
  return { data: await parseSuccessBody<T>(response), response };
}

// --- Typed helpers -------------------------------------------------------------------------

export async function apiGet<T>(path: string, options?: Omit<RequestOptions, 'body'>): Promise<T> {
  const { data } = await send<T>('GET', path, options);
  return data;
}

export async function apiPost<T>(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, 'body'>,
): Promise<T> {
  const requestOptions: RequestOptions =
    body === undefined ? { ...options } : { ...options, body };
  const { data } = await send<T>('POST', path, requestOptions);
  return data;
}

export async function apiPatch<T>(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, 'body'>,
): Promise<T> {
  const requestOptions: RequestOptions =
    body === undefined ? { ...options } : { ...options, body };
  const { data } = await send<T>('PATCH', path, requestOptions);
  return data;
}

export async function apiPut<T>(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, 'body'>,
): Promise<T> {
  const requestOptions: RequestOptions =
    body === undefined ? { ...options } : { ...options, body };
  const { data } = await send<T>('PUT', path, requestOptions);
  return data;
}

export async function apiDelete<T = void>(
  path: string,
  options?: Omit<RequestOptions, 'body'>,
): Promise<T> {
  const { data } = await send<T>('DELETE', path, options);
  return data;
}

// --- File downloads ------------------------------------------------------------------------

export interface DownloadResult {
  readonly blob: Blob;
  /** Filename parsed from Content-Disposition, or the endpoint's fallback when absent. */
  readonly filename: string;
  readonly contentType: string | null;
}

/** Parses RFC 6266 Content-Disposition filenames (filename* preferred, then filename). */
export function parseAttachmentFilename(header: string | null): string | null {
  if (header === null) return null;
  const extended = /filename\*\s*=\s*([^;]+)/i.exec(header);
  if (extended?.[1] !== undefined) {
    const raw = extended[1].trim().replace(/^["']|["']$/g, '');
    const separator = raw.indexOf("''");
    const encoded = separator >= 0 ? raw.slice(separator + 2) : raw;
    try {
      const decoded = decodeURIComponent(encoded);
      if (decoded !== '') return decoded;
    } catch {
      // Fall through to the plain filename parameter.
    }
  }
  const simple = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  if (simple !== null) {
    const value = (simple[2] ?? simple[1] ?? '').trim();
    if (value !== '') return value;
  }
  return null;
}

/**
 * POST that downloads a file response (POST /profile/export). Error envelopes are parsed into
 * ApiError exactly like JSON requests (including Retry-After on 429); the response body is read
 * as a Blob and the attachment filename from Content-Disposition.
 */
export async function apiPostDownload(
  path: string,
  body?: unknown,
  options?: Omit<RequestOptions, 'body'>,
): Promise<DownloadResult> {
  const headers: Record<string, string> = { Accept: '*/*', ...options?.headers };
  const requestOptions: RequestOptions =
    body === undefined
      ? { ...options, headers }
      : { ...options, headers, body };
  const response = await request('POST', path, requestOptions);
  const filename = parseAttachmentFilename(response.headers.get('Content-Disposition')) ?? 'seer-export';
  const blob = await response.blob();
  return { blob, filename, contentType: response.headers.get('Content-Type') };
}

function withIdempotencyKey(error: unknown, key: string): unknown {
  if (error instanceof ApiError && error.idempotencyKey === null) {
    return new ApiError({
      status: error.status,
      code: error.code,
      message: error.message,
      fields: error.fields,
      requestId: error.requestId,
      retryAfterSeconds: error.retryAfterSeconds,
      replayed: error.replayed,
      idempotencyKey: key,
    });
  }
  return error;
}

async function sendIdempotent<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  options: IdempotentRequestOptions = {},
): Promise<IdempotentResult<T>> {
  const { idempotencyKey, ...requestOptions } = options;
  const key = idempotencyKey ?? newIdempotencyKey();
  const headers: Record<string, string> = {
    ...requestOptions.headers,
    'Idempotency-Key': key,
  };
  let response: Response;
  let data: T;
  try {
    const result = await send<T>(method, path, {
      ...requestOptions,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    response = result.response;
    data = result.data;
  } catch (error) {
    throw withIdempotencyKey(error, key);
  }
  return { data, idempotencyKey: key, replayed: response.headers.get('Idempotency-Replayed') === 'true' };
}

/** POST that requires an Idempotency-Key (the 28 starred ledger endpoints). */
export function apiPostIdempotent<T>(
  path: string,
  body?: unknown,
  options?: IdempotentRequestOptions,
): Promise<IdempotentResult<T>> {
  return sendIdempotent<T>('POST', path, body, options);
}

export function apiPutIdempotent<T>(
  path: string,
  body?: unknown,
  options?: IdempotentRequestOptions,
): Promise<IdempotentResult<T>> {
  return sendIdempotent<T>('PUT', path, body, options);
}

export function apiPatchIdempotent<T>(
  path: string,
  body?: unknown,
  options?: IdempotentRequestOptions,
): Promise<IdempotentResult<T>> {
  return sendIdempotent<T>('PATCH', path, body, options);
}

export function apiDeleteIdempotent<T = void>(
  path: string,
  options?: IdempotentRequestOptions,
): Promise<IdempotentResult<T>> {
  return sendIdempotent<T>('DELETE', path, undefined, options);
}
