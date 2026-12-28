// Display and error helpers for the security settings screen.
import {
  apiErrorMessage,
  describeRateLimit,
  isApiError,
} from '../../../lib/api-client';
import { formatTimestamp } from '../../../lib/format';

export { formatTimestamp };

export const WRONG_CURRENT_PASSWORD_MESSAGE =
  'Current password is not correct. Check it and try again.';

export const DELETION_CONFIRM_PHRASE = 'DELETE MY ACCOUNT';

export const DEVICE_TRUST_REQUIRED_MESSAGE =
  'This browser is not a trusted device. Remember this device in the Trusted devices section before requesting a password reset.';

export const RESET_CANCEL_DENIED_MESSAGE =
  'This session was created after the reset request, so it cannot cancel it. Sign in with your password or use a recovery code to cancel the reset.';

export const RESET_EXPIRED_MESSAGE =
  'This reset request has expired. Request a new one from a trusted device.';

export const RESET_NOT_PENDING_MESSAGE = 'There is no open reset request to do that.';

export function securityErrorMessage(error: unknown, fallback: string): string {
  if (isApiError(error) && (error.status === 429 || error.code === 'RATE_LIMITED')) {
    return describeRateLimit(error);
  }
  return apiErrorMessage(error, fallback);
}

// Coarse client-side platform label derived from navigator.userAgent. Advisory only: the
// platform field stays editable and the server accepts any 1-100 character string.
export function detectPlatform(userAgent: string): string {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'iOS';
  if (/Android/i.test(userAgent)) return 'Android';
  if (/CrOS/i.test(userAgent)) return 'ChromeOS';
  if (/Windows/i.test(userAgent)) return 'Windows';
  if (/Mac OS X|Macintosh|darwin/i.test(userAgent)) return 'macOS';
  if (/Linux/i.test(userAgent)) return 'Linux';
  return 'Unknown platform';
}

export function currentPlatform(): string {
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return detectPlatform(userAgent);
}

// Human-readable remaining time until an ISO timestamp, used in the reset "not ready" copy.
export function describeRemaining(targetIso: string, now: number = Date.now()): string {
  const target = new Date(targetIso).getTime();
  if (Number.isNaN(target)) return 'at an unknown time';
  const diff = target - now;
  if (diff <= 0) return 'now';
  if (diff < 60_000) return 'in less than a minute';
  const minutes = Math.ceil(diff / 60_000);
  if (minutes < 60) return `in about ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.round(diff / 3_600_000);
  if (hours < 48) return `in about ${String(hours)} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(diff / 86_400_000);
  return `in about ${String(days)} ${days === 1 ? 'day' : 'days'}`;
}

export function trustedDeviceRevokeError(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'NOT_FOUND') {
      return 'That trusted device was not found. It may already have been revoked.';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not revoke the trusted device. Please try again.');
}

export function trustedDeviceCreateError(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    if (error.code === 'REAUTH_REQUIRED') {
      return 'Re-enter your password to remember this device.';
    }
  }
  return apiErrorMessage(error, 'Could not remember this device. Please try again.');
}

export function deviceResetRequestError(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 401 || error.code === 'UNAUTHENTICATED') {
      return DEVICE_TRUST_REQUIRED_MESSAGE;
    }
    if (error.code === 'RESET_ALREADY_PENDING') {
      return 'A reset request is already pending. Refresh the status to see it.';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not request a password reset. Please try again.');
}

export function deviceResetCancelError(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'RESET_CANCEL_DENIED') return RESET_CANCEL_DENIED_MESSAGE;
    if (error.code === 'RESET_NOT_PENDING') {
      return 'There is no pending reset request to cancel.';
    }
    if (error.code === 'REAUTH_REQUIRED') {
      return 'Re-enter your password to cancel the reset.';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not cancel the pending reset. Please try again.');
}

export function deviceResetCompleteError(
  error: unknown,
  reset: { readonly effectiveAt: string; readonly effectiveAtLabel: string } | null,
  now: number = Date.now(),
): string {
  if (isApiError(error)) {
    if (error.code === 'DEVICE_MISMATCH') {
      return 'This browser is not the trusted device that requested the reset. Complete the reset from that device, or cancel it from another signed-in session.';
    }
    if (error.code === 'RESET_NOT_READY') {
      if (reset === null) {
        return 'This reset is not ready yet. Try again after its effective time.';
      }
      return `This reset is not ready yet. It becomes effective at ${reset.effectiveAtLabel} (${describeRemaining(reset.effectiveAt, now)}). Try again then.`;
    }
    if (error.code === 'RESET_EXPIRED') return RESET_EXPIRED_MESSAGE;
    if (error.code === 'RESET_NOT_PENDING') return RESET_NOT_PENDING_MESSAGE;
    if (error.status === 401 || error.code === 'UNAUTHENTICATED') {
      return DEVICE_TRUST_REQUIRED_MESSAGE;
    }
    if (error.status === 423 || error.code === 'PROFILE_SUSPENDED') {
      return 'This account is closed because the deletion grace period ended. Signing in and password reset are no longer possible.';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not complete the password reset. Please try again.');
}

export function deletionError(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'DELETION_STATE_CONFLICT') {
      return 'This profile already has a scheduled deletion.';
    }
    if (error.code === 'DELETION_GRACE_ENDED') {
      return 'The deletion grace period for this profile has already ended.';
    }
    if (error.status === 423 || error.code === 'PROFILE_SUSPENDED') {
      return 'This account is closed because the deletion grace period ended.';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not schedule profile deletion. Please try again.');
}

/** Short display form of a UUID for inline labels. */
export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}
