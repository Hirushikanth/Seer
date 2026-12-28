import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import {
  DELETION_CONFIRM_PHRASE,
  DEVICE_TRUST_REQUIRED_MESSAGE,
  RESET_CANCEL_DENIED_MESSAGE,
  deletionError,
  describeRemaining,
  detectPlatform,
  deviceResetCancelError,
  deviceResetCompleteError,
  deviceResetRequestError,
  formatTimestamp,
  trustedDeviceCreateError,
  trustedDeviceRevokeError,
} from './security-helpers';

function apiError(status: number, code: string, extra: { retryAfterSeconds?: number } = {}): ApiError {
  return new ApiError({
    status,
    code: code as never,
    message: 'Server message.',
    requestId: 'req-helper',
    retryAfterSeconds: extra.retryAfterSeconds ?? null,
  });
}

describe('detectPlatform', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iOS'],
    ['Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 'iOS'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9)', 'Android'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)', 'macOS'],
    ['Mozilla/5.0 (darwin) AppleWebKit/537.36 jsdom/31.3.0', 'macOS'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)', 'ChromeOS'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 'Linux'],
    ['', 'Unknown platform'],
  ])('maps %s to %s', (userAgent, expected) => {
    expect(detectPlatform(userAgent)).toBe(expected);
  });
});

describe('describeRemaining', () => {
  const now = Date.parse('2026-12-29T00:00:00.000Z');

  it('describes minutes, hours and days remaining', () => {
    expect(describeRemaining('2026-12-29T00:00:30.000Z', now)).toBe('in less than a minute');
    expect(describeRemaining('2026-12-29T00:05:00.000Z', now)).toBe('in about 5 minutes');
    expect(describeRemaining('2026-12-29T00:01:00.000Z', now)).toBe('in about 1 minute');
    expect(describeRemaining('2026-12-29T03:00:00.000Z', now)).toBe('in about 3 hours');
    expect(describeRemaining('2026-12-29T01:00:00.000Z', now)).toBe('in about 1 hour');
    expect(describeRemaining('2027-01-01T00:00:00.000Z', now)).toBe('in about 3 days');
    expect(describeRemaining('2026-12-31T00:00:00.000Z', now)).toBe('in about 2 days');
  });

  it('handles past and invalid timestamps', () => {
    expect(describeRemaining('2026-12-28T00:00:00.000Z', now)).toBe('now');
    expect(describeRemaining('not-a-date', now)).toBe('at an unknown time');
  });
});

describe('formatTimestamp', () => {
  it('formats in the user time zone and date format and leaves invalid input unchanged', () => {
    expect(formatTimestamp('2026-12-29T00:00:00.000Z', 'DD/MM/YYYY', 'Asia/Colombo')).toBe(
      '29/12/2026 05:30',
    );
    expect(formatTimestamp('2026-12-29T00:00:00.000Z', 'YYYY-MM-DD', 'UTC')).toBe(
      '2026-12-29 00:00',
    );
    expect(formatTimestamp('nope', 'YYYY-MM-DD', 'UTC')).toBe('nope');
  });
});

describe('error copy mapping', () => {
  it('maps trusted device errors', () => {
    expect(trustedDeviceRevokeError(apiError(404, 'NOT_FOUND'))).toBe(
      'That trusted device was not found. It may already have been revoked.',
    );
    expect(trustedDeviceRevokeError(apiError(429, 'RATE_LIMITED', { retryAfterSeconds: 5 }))).toBe(
      'Too many requests. Try again in 5 seconds.',
    );
    expect(trustedDeviceRevokeError(apiError(500, 'INTERNAL_ERROR'))).toBe('Server message.');
    expect(trustedDeviceRevokeError(null)).toBe(
      'Could not revoke the trusted device. Please try again.',
    );

    expect(trustedDeviceCreateError(apiError(429, 'RATE_LIMITED', { retryAfterSeconds: 10 }))).toBe(
      'Too many requests. Try again in 10 seconds.',
    );
    expect(trustedDeviceCreateError(apiError(403, 'REAUTH_REQUIRED'))).toBe(
      'Re-enter your password to remember this device.',
    );
    expect(trustedDeviceCreateError(null)).toBe(
      'Could not remember this device. Please try again.',
    );
    expect(trustedDeviceCreateError('nope')).toBe('nope');
  });

  it('maps device-reset request and cancel errors', () => {
    expect(deviceResetRequestError(apiError(401, 'UNAUTHENTICATED'))).toBe(
      DEVICE_TRUST_REQUIRED_MESSAGE,
    );
    expect(deviceResetRequestError(apiError(409, 'RESET_ALREADY_PENDING'))).toBe(
      'A reset request is already pending. Refresh the status to see it.',
    );
    expect(deviceResetRequestError(apiError(429, 'RATE_LIMITED', { retryAfterSeconds: 7 }))).toBe(
      'Too many requests. Try again in 7 seconds.',
    );
    expect(deviceResetRequestError(undefined)).toBe(
      'Could not request a password reset. Please try again.',
    );

    expect(deviceResetCancelError(apiError(403, 'RESET_CANCEL_DENIED'))).toBe(
      RESET_CANCEL_DENIED_MESSAGE,
    );
    expect(deviceResetCancelError(apiError(409, 'RESET_NOT_PENDING'))).toBe(
      'There is no pending reset request to cancel.',
    );
    expect(deviceResetCancelError(apiError(403, 'REAUTH_REQUIRED'))).toBe(
      'Re-enter your password to cancel the reset.',
    );
    expect(deviceResetCancelError(apiError(429, 'RATE_LIMITED', { retryAfterSeconds: 9 }))).toBe(
      'Too many requests. Try again in 9 seconds.',
    );
    expect(deviceResetCancelError({})).toBe(
      'Could not cancel the pending reset. Please try again.',
    );
  });

  it('maps device-reset completion errors with countdown copy and full matrix', () => {
    const reset = {
      effectiveAt: '2027-01-01T00:00:00.000Z',
      effectiveAtLabel: '01/01/2027 05:30',
    };
    const now = Date.parse('2026-12-29T00:00:00.000Z');
    expect(deviceResetCompleteError(apiError(403, 'DEVICE_MISMATCH'), reset, now)).toBe(
      'This browser is not the trusted device that requested the reset. Complete the reset from that device, or cancel it from another signed-in session.',
    );
    expect(deviceResetCompleteError(apiError(409, 'RESET_NOT_READY'), reset, now)).toBe(
      'This reset is not ready yet. It becomes effective at 01/01/2027 05:30 (in about 3 days). Try again then.',
    );
    expect(deviceResetCompleteError(apiError(409, 'RESET_NOT_READY'), null, now)).toBe(
      'This reset is not ready yet. Try again after its effective time.',
    );
    expect(deviceResetCompleteError(apiError(409, 'RESET_EXPIRED'), reset, now)).toBe(
      'This reset request has expired. Request a new one from a trusted device.',
    );
    expect(deviceResetCompleteError(apiError(409, 'RESET_NOT_PENDING'), reset, now)).toBe(
      'There is no open reset request to do that.',
    );
    expect(deviceResetCompleteError(apiError(401, 'UNAUTHENTICATED'), reset, now)).toBe(
      DEVICE_TRUST_REQUIRED_MESSAGE,
    );
    expect(deviceResetCompleteError(apiError(423, 'PROFILE_SUSPENDED'), reset, now)).toBe(
      'This account is closed because the deletion grace period ended. Signing in and password reset are no longer possible.',
    );
    expect(
      deviceResetCompleteError(apiError(429, 'RATE_LIMITED', { retryAfterSeconds: 2 }), reset, now),
    ).toBe('Too many requests. Try again in 2 seconds.');
    expect(deviceResetCompleteError(null, reset, now)).toBe(
      'Could not complete the password reset. Please try again.',
    );
    expect(deviceResetCompleteError('boom', reset, now)).toBe('boom');
  });

  it('maps deletion errors and exports the exact confirm phrase', () => {
    expect(DELETION_CONFIRM_PHRASE).toBe('DELETE MY ACCOUNT');
    expect(deletionError(apiError(429, 'RATE_LIMITED', { retryAfterSeconds: 30 }))).toBe(
      'Too many requests. Try again in 30 seconds.',
    );
    expect(deletionError(apiError(409, 'DELETION_STATE_CONFLICT'))).toBe(
      'This profile already has a scheduled deletion.',
    );
    expect(deletionError(apiError(409, 'DELETION_GRACE_ENDED'))).toBe(
      'The deletion grace period for this profile has already ended.',
    );
    expect(deletionError(apiError(423, 'PROFILE_SUSPENDED'))).toBe(
      'This account is closed because the deletion grace period ended.',
    );
    expect(deletionError(null)).toBe('Could not schedule profile deletion. Please try again.');
    expect(deletionError('x')).toBe('x');
  });
});
