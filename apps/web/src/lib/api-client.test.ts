import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDelete,
  apiDeleteIdempotent,
  apiErrorMessage,
  apiGet,
  apiPatch,
  apiPatchIdempotent,
  apiPost,
  apiPostDownload,
  apiPostIdempotent,
  apiPut,
  apiPutIdempotent,
  describeRateLimit,
  fieldErrorFor,
  getCsrfToken,
  IDEMPOTENCY_KEY_PATTERN,
  isApiError,
  newIdempotencyKey,
  onApiEvent,
  parseAttachmentFilename,
  setCsrfToken,
} from './api-client';

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

function errorResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse(body, { status, headers });
}

const fetchMock = vi.fn<typeof fetch>();

function requestAt(callIndex = 0): { url: string; init: RequestInit; headers: Headers } {
  const call = fetchMock.mock.calls[callIndex];
  if (call === undefined) throw new Error('fetch was not called');
  const [input, init = {}] = call;
  const headers = new Headers(init.headers);
  return { url: String(input), init, headers };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  setCsrfToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe('api client request plumbing', () => {
  it('GETs /api/v1 paths with same-origin credentials and query parameters', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [] }));
    const data = await apiGet<{ items: unknown[] }>('/accounts', {
      query: { status: 'ACTIVE', limit: 50, cursor: undefined, archived: null },
    });
    expect(data).toEqual({ items: [] });
    const { url, init, headers } = requestAt();
    expect(url).toBe('/api/v1/accounts?status=ACTIVE&limit=50');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBeUndefined();
    expect(headers.has('Content-Type')).toBe(false);
    expect(headers.has('X-CSRF-Token')).toBe(false);
    expect(headers.has('Origin')).toBe(false);
  });

  it('serializes JSON bodies and sends X-CSRF-Token on unsafe methods only', async () => {
    setCsrfToken('csrf-token-value');
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiPost('/accounts', { name: 'Cash', openingBalance: '10.00' });
    const post = requestAt();
    expect(post.init.method).toBe('POST');
    expect(post.headers.get('Content-Type')).toBe('application/json');
    expect(post.headers.get('X-CSRF-Token')).toBe('csrf-token-value');
    expect(post.headers.has('Origin')).toBe(false);
    expect(JSON.parse(String(post.init.body))).toEqual({ name: 'Cash', openingBalance: '10.00' });

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiPatch('/accounts/1', { name: 'Wallet' });
    expect(requestAt(1).headers.get('X-CSRF-Token')).toBe('csrf-token-value');

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiPut('/accounts/1/opening-balance', { openingBalance: null });
    expect(requestAt(2).init.method).toBe('PUT');
    expect(requestAt(2).headers.get('X-CSRF-Token')).toBe('csrf-token-value');

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiDelete('/accounts/1')).resolves.toBeUndefined();
    expect(requestAt(3).init.method).toBe('DELETE');
    expect(requestAt(3).headers.get('X-CSRF-Token')).toBe('csrf-token-value');
    expect(requestAt(3).headers.has('Content-Type')).toBe(false);
  });

  it('returns undefined for 204 and empty bodies', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiDelete('/session')).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 200 }));
    await expect(apiGet('/empty')).resolves.toBeUndefined();
  });

  it('omits X-CSRF-Token when no token is set', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiPost('/auth/signin', { username: 'alice', password: 'x' });
    expect(requestAt().headers.has('X-CSRF-Token')).toBe(false);
  });
});

describe('api client error envelopes', () => {
  it('parses the contract error envelope into ApiError', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        422,
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Check the highlighted fields.',
            requestId: 'req-123',
            fields: [{ path: 'amount', code: 'TOO_MANY_DECIMALS', message: 'LKR allows 2 decimal places.' }],
          },
        },
        { 'X-Request-Id': 'req-123' },
      ),
    );
    const failure = await apiPost('/transactions', {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    const error = failure as ApiError;
    expect(isApiError(error)).toBe(true);
    expect(error.status).toBe(422);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toBe('Check the highlighted fields.');
    expect(error.requestId).toBe('req-123');
    expect(error.fields).toHaveLength(1);
    expect(error.fieldError('amount')).toBe('LKR allows 2 decimal places.');
    expect(error.fieldError('other')).toBeNull();
    expect(fieldErrorFor(error, 'amount')).toBe('LKR allows 2 decimal places.');
    expect(error.retryAfterSeconds).toBeNull();
    expect(error.replayed).toBe(false);
    expect(error.idempotencyKey).toBeNull();
  });

  it('captures Retry-After on 429 and builds retry text', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        429,
        { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', requestId: 'req-429' } },
        { 'Retry-After': '45' },
      ),
    );
    const error = (await apiPost('/auth/signin', {}).catch((e: unknown) => e)) as ApiError;
    expect(error.status).toBe(429);
    expect(error.code).toBe('RATE_LIMITED');
    expect(error.retryAfterSeconds).toBe(45);
    expect(describeRateLimit(error)).toBe('Too many requests. Try again in 45 seconds.');
    expect(describeRateLimit(new ApiError({ status: 429, code: 'RATE_LIMITED', message: 'x', retryAfterSeconds: 1 }))).toBe(
      'Too many requests. Try again in 1 second.',
    );
    expect(describeRateLimit(new ApiError({ status: 429, code: 'RATE_LIMITED', message: 'x' }))).toBe(
      'Too many requests. Please wait a moment and try again.',
    );
  });

  it('falls back to a typed error when the body is not an envelope', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<html>bad gateway</html>', {
        status: 503,
        headers: { 'X-Request-Id': 'req-503' },
      }),
    );
    const error = (await apiGet('/accounts').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.status).toBe(503);
    expect(error.requestId).toBe('req-503');
    expect(error.message).toBe('Request failed with status 503.');
    expect(error.fields).toEqual([]);
  });

  it('falls back to the response header when the envelope has no requestId', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        404,
        { error: { code: 'NOT_FOUND', message: 'The resource was not found.' } },
        { 'X-Request-Id': 'req-header' },
      ),
    );
    const error = (await apiGet('/accounts/missing').catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('NOT_FOUND');
    expect(error.requestId).toBe('req-header');
  });

  it('wraps network failures in ApiError NETWORK_ERROR', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const error = (await apiGet('/accounts').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
    expect(isApiError(error)).toBe(true);
  });

  it('rethrows abort errors unchanged', async () => {
    const abort = new DOMException('Aborted', 'AbortError');
    fetchMock.mockRejectedValueOnce(abort);
    await expect(apiGet('/accounts')).rejects.toBe(abort);
  });

  it('formats unknown errors for display', () => {
    expect(apiErrorMessage(new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'Boom' }))).toBe('Boom');
    expect(apiErrorMessage(new Error('Plain'))).toBe('Plain');
    expect(apiErrorMessage('text')).toBe('text');
    expect(apiErrorMessage(null)).toBe('Something went wrong. Please try again.');
    expect(apiErrorMessage(null, 'Custom')).toBe('Custom');
  });
});

describe('api client session events', () => {
  it('emits session-expired on 401 UNAUTHENTICATED only', async () => {
    const onExpired = vi.fn();
    const off = onApiEvent('session-expired', onExpired);
    fetchMock.mockResolvedValueOnce(
      errorResponse(401, { error: { code: 'INVALID_CREDENTIALS', message: 'The credentials are not valid.', requestId: 'r1' } }),
    );
    await apiPost('/auth/signin', {}).catch(() => undefined);
    expect(onExpired).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      errorResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.', requestId: 'r2' } }),
    );
    await apiGet('/accounts').catch(() => undefined);
    expect(onExpired).toHaveBeenCalledTimes(1);
    off();
  });

  it('emits suspended on 423', async () => {
    const onSuspended = vi.fn();
    const off = onApiEvent('suspended', onSuspended);
    fetchMock.mockResolvedValueOnce(
      errorResponse(423, { error: { code: 'PROFILE_SUSPENDED', message: 'The profile is suspended.', requestId: 'r3' } }),
    );
    await apiGet('/accounts').catch(() => undefined);
    expect(onSuspended).toHaveBeenCalledTimes(1);
    off();
  });

  it('suppresses events when skipSessionEvents is set', async () => {
    const onExpired = vi.fn();
    const onSuspended = vi.fn();
    const offExpired = onApiEvent('session-expired', onExpired);
    const offSuspended = onApiEvent('suspended', onSuspended);
    fetchMock.mockResolvedValueOnce(
      errorResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.', requestId: 'r4' } }),
    );
    await apiGet('/session', { skipSessionEvents: true }).catch(() => undefined);
    fetchMock.mockResolvedValueOnce(
      errorResponse(423, { error: { code: 'PROFILE_SUSPENDED', message: 'The profile is suspended.', requestId: 'r5' } }),
    );
    await apiPost('/auth/signin', {}, { skipSessionEvents: true }).catch(() => undefined);
    expect(onExpired).not.toHaveBeenCalled();
    expect(onSuspended).not.toHaveBeenCalled();
    offExpired();
    offSuspended();
  });
});

describe('idempotency helpers', () => {
  it('generates URL-safe keys of 16-128 characters', () => {
    const keys = new Set<string>();
    for (let index = 0; index < 50; index += 1) {
      const key = newIdempotencyKey();
      expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);
      expect(key.length).toBeGreaterThanOrEqual(16);
      expect(key.length).toBeLessThanOrEqual(128);
      keys.add(key);
    }
    expect(keys.size).toBe(50);
  });

  it('sends an Idempotency-Key on idempotent POST and reports replay flags', async () => {
    setCsrfToken('csrf');
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'txn-1' }, { status: 201, headers: { 'Idempotency-Replayed': 'true' } }),
    );
    const result = await apiPostIdempotent<{ id: string }>('/transactions', { amount: '12.50' });
    expect(result.data).toEqual({ id: 'txn-1' });
    expect(result.replayed).toBe(true);
    expect(result.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    const { headers } = requestAt();
    expect(headers.get('Idempotency-Key')).toBe(result.idempotencyKey);
    expect(headers.get('X-CSRF-Token')).toBe('csrf');
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('reuses an explicitly supplied key and reports non-replayed responses', async () => {
    const key = 'retry-key-0123456789';
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const result = await apiPutIdempotent('/accounts/1/opening-balance', { openingBalance: null }, { idempotencyKey: key });
    expect(result.idempotencyKey).toBe(key);
    expect(result.replayed).toBe(false);
    expect(requestAt().headers.get('Idempotency-Key')).toBe(key);
  });

  it('sends Idempotency-Key without a body on idempotent DELETE', async () => {
    setCsrfToken('csrf');
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await apiDeleteIdempotent('/accounts/1');
    expect(result.data).toBeUndefined();
    expect(result.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    const { init, headers } = requestAt();
    expect(init.method).toBe('DELETE');
    expect(headers.get('Idempotency-Key')).toBe(result.idempotencyKey);
    expect(init.body).toBeUndefined();
  });

  it('sends an Idempotency-Key on idempotent PATCH with CSRF and reports replay flags', async () => {
    setCsrfToken('csrf');
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { id: 'tag-1', name: 'Trips' },
        { status: 200, headers: { 'Idempotency-Replayed': 'true' } },
      ),
    );
    const result = await apiPatchIdempotent<{ id: string; name: string }>(
      '/tags/tag-1',
      { name: 'Trips' },
    );
    expect(result.data).toEqual({ id: 'tag-1', name: 'Trips' });
    expect(result.replayed).toBe(true);
    expect(result.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    const { init, headers } = requestAt();
    expect(init.method).toBe('PATCH');
    expect(headers.get('Idempotency-Key')).toBe(result.idempotencyKey);
    expect(headers.get('X-CSRF-Token')).toBe('csrf');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'Trips' });
  });

  it('reuses an explicitly supplied key for idempotent PATCH without replay', async () => {
    const key = 'patch-retry-key-0123456789';
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const result = await apiPatchIdempotent('/categories/1', { name: 'Food' }, { idempotencyKey: key });
    expect(result.idempotencyKey).toBe(key);
    expect(result.replayed).toBe(false);
    expect(requestAt().headers.get('Idempotency-Key')).toBe(key);
  });

  it('exposes replay flags on errors too', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        409,
        { error: { code: 'ALREADY_REVERSED', message: 'The transaction has already been reversed.', requestId: 'r9' } },
        { 'Idempotency-Replayed': 'true' },
      ),
    );
    const error = (await apiPostIdempotent('/transactions/1/reverse').catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('ALREADY_REVERSED');
    expect(error.replayed).toBe(true);
    expect(error.idempotencyKey).toBe(requestAt().headers.get('Idempotency-Key'));
  });

  it('attaches the generated or supplied key to ApiError on failure for every idempotent helper', async () => {
    const conflict = errorResponse(409, {
      error: { code: 'ALREADY_REVERSED', message: 'Already reversed.', requestId: 'r10' },
    });

    fetchMock.mockResolvedValueOnce(conflict);
    const postError = (await apiPostIdempotent('/transactions/1/reverse').catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(postError).toBeInstanceOf(ApiError);
    expect(postError.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(postError.idempotencyKey).toBe(requestAt(0).headers.get('Idempotency-Key'));

    const supplied = 'caller-supplied-key-0123456789';
    fetchMock.mockResolvedValueOnce(
      errorResponse(503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'Try again.', requestId: 'r11' } }),
    );
    const putError = (await apiPutIdempotent(
      '/accounts/1/opening-balance',
      { openingBalance: null },
      { idempotencyKey: supplied },
    ).catch((e: unknown) => e)) as ApiError;
    expect(putError.idempotencyKey).toBe(supplied);

    fetchMock.mockResolvedValueOnce(
      errorResponse(
        422,
        { error: { code: 'VALIDATION_FAILED', message: 'Check fields.', requestId: 'r12' } },
        { 'Idempotency-Replayed': 'true' },
      ),
    );
    const patchError = (await apiPatchIdempotent('/tags/1', { name: '' }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(patchError).toBeInstanceOf(ApiError);
    expect(patchError.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(patchError.idempotencyKey).toBe(requestAt(2).headers.get('Idempotency-Key'));
    expect(patchError.replayed).toBe(true);
    expect(patchError.status).toBe(422);

    fetchMock.mockResolvedValueOnce(
      errorResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.', requestId: 'r13' } }),
    );
    const deleteError = (await apiDeleteIdempotent('/tags/1').catch((e: unknown) => e)) as ApiError;
    expect(deleteError.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(deleteError.idempotencyKey).toBe(requestAt(3).headers.get('Idempotency-Key'));

    // Network failures are typed ApiErrors too, and still carry the key for a safe retry.
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const networkError = (await apiPostIdempotent('/transaction-drafts/1/post').catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(networkError.code).toBe('NETWORK_ERROR');
    expect(networkError.idempotencyKey).toMatch(IDEMPOTENCY_KEY_PATTERN);

    // Plain helpers never claim an idempotency key.
    fetchMock.mockResolvedValueOnce(
      errorResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found.', requestId: 'r14' } }),
    );
    const plainError = (await apiGet('/accounts/missing').catch((e: unknown) => e)) as ApiError;
    expect(plainError.idempotencyKey).toBeNull();
  });

  it('does not send Idempotency-Key on plain helpers', async () => {
    setCsrfToken(null);
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiPost('/session/reauth', { password: 'x' });
    expect(requestAt().headers.has('Idempotency-Key')).toBe(false);
    expect(getCsrfToken()).toBeNull();
  });
});

describe('file downloads', () => {
  it('parses RFC 6266 Content-Disposition filenames', () => {
    expect(parseAttachmentFilename(null)).toBeNull();
    expect(parseAttachmentFilename('attachment; filename="seer-export.json"')).toBe(
      'seer-export.json',
    );
    expect(parseAttachmentFilename('attachment; filename=seer-export.csv')).toBe('seer-export.csv');
    expect(
      parseAttachmentFilename("attachment; filename*=UTF-8''seer-export-%C3%A9.zip"),
    ).toBe('seer-export-é.zip');
    expect(
      parseAttachmentFilename('attachment; filename="fallback.zip"; filename*=UTF-8\'\'seer%20data.zip'),
    ).toBe('seer data.zip');
    expect(parseAttachmentFilename('attachment')).toBeNull();
    expect(parseAttachmentFilename("attachment; filename*=UTF-8''%E0%A4%A")).toBeNull();
  });

  it('POSTs the export request with CSRF and returns the Blob, filename and content type', async () => {
    setCsrfToken('csrf-export');
    fetchMock.mockResolvedValueOnce(
      new Response('{"hello":"world"}', {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': 'attachment; filename="seer-export.json"',
          'Cache-Control': 'no-store',
        },
      }),
    );
    const result = await apiPostDownload('/profile/export', { format: 'json' });
    expect(result.filename).toBe('seer-export.json');
    expect(result.contentType).toBe('application/json');
    expect(result.blob).toBeInstanceOf(Blob);
    expect(await result.blob.text()).toBe('{"hello":"world"}');
    const { url, init, headers } = requestAt();
    expect(url).toBe('/api/v1/profile/export');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Accept')).toBe('*/*');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-export');
    expect(JSON.parse(String(init.body))).toEqual({ format: 'json' });
  });

  it('falls back to seer-export when Content-Disposition is missing and supports filename*', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob(['zip-bytes']), {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      }),
    );
    const fallback = await apiPostDownload('/profile/export', { format: 'csv' });
    expect(fallback.filename).toBe('seer-export');
    expect(fallback.contentType).toBe('application/zip');

    fetchMock.mockResolvedValueOnce(
      new Response(new Blob(['zip-bytes']), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': "attachment; filename*=UTF-8''seer-account.zip",
        },
      }),
    );
    const named = await apiPostDownload('/profile/export', { format: 'csv' });
    expect(named.filename).toBe('seer-account.zip');
  });

  it('parses error envelopes and Retry-After on download failures', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(
        429,
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Try again later.',
            requestId: 'req-export-429',
          },
        },
        { 'Retry-After': '60' },
      ),
    );
    const failure = (await apiPostDownload('/profile/export', { format: 'json' }).catch(
      (error: unknown) => error,
    )) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(429);
    expect(failure.code).toBe('RATE_LIMITED');
    expect(failure.retryAfterSeconds).toBe(60);
    expect(failure.requestId).toBe('req-export-429');
    expect(describeRateLimit(failure)).toBe('Too many requests. Try again in 60 seconds.');
  });

  it('wraps network failures on downloads in ApiError NETWORK_ERROR', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const failure = (await apiPostDownload('/profile/export', { format: 'json' }).catch(
      (error: unknown) => error,
    )) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.code).toBe('NETWORK_ERROR');
    expect(failure.status).toBe(0);
  });
});
