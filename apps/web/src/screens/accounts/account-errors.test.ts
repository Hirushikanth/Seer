import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api-client';
import { accountErrorText, isRetryableWithSameKey } from './account-errors';

function archivedError(): ApiError {
  return new ApiError({
    status: 409,
    code: 'ACCOUNT_ARCHIVED',
    message: 'The account is archived.',
    requestId: 'req-archived',
  });
}

describe('accountErrorText', () => {
  it('uses opening-balance-specific ACCOUNT_ARCHIVED copy only for opening-balance contexts', () => {
    expect(accountErrorText(archivedError(), 'openingBalance')).toBe(
      'This account is archived. Unarchive it before changing its opening balance.',
    );
    expect(accountErrorText(archivedError(), 'removeOpeningBalance')).toBe(
      'This account is archived. Unarchive it before changing its opening balance.',
    );
    for (const context of ['create', 'edit', 'archive', 'unarchive', 'delete'] as const) {
      expect(accountErrorText(archivedError(), context)).toBe(
        'This account is archived. Unarchive it before making changes.',
      );
    }
  });
});

describe('isRetryableWithSameKey', () => {
  it('treats only network failures and 5xx responses as retryable with the same key', () => {
    expect(
      isRetryableWithSameKey(new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'offline' })),
    ).toBe(true);
    expect(
      isRetryableWithSameKey(
        new ApiError({ status: 503, code: 'SERVICE_UNAVAILABLE', message: 'later' }),
      ),
    ).toBe(true);
    expect(
      isRetryableWithSameKey(
        new ApiError({ status: 422, code: 'VALIDATION_FAILED', message: 'bad' }),
      ),
    ).toBe(false);
    expect(isRetryableWithSameKey(new Error('plain'))).toBe(false);
  });
});
