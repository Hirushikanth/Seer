// Friendly auth error copy keyed on the stable error code / status (never by matching message
// text). The requestId reference is shown alongside for support.
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';

export interface AuthErrorTextOptions {
  readonly invalidCredentials?: string | undefined;
}

export function authErrorText(error: unknown, options: AuthErrorTextOptions = {}): string {
  if (isApiError(error)) {
    if (error.status === 423 || error.code === 'PROFILE_SUSPENDED') {
      return 'This account is closed because the deletion grace period ended. Data deletion is in progress, and signing in is no longer possible.';
    }
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    if (error.code === 'INVALID_CREDENTIALS') {
      return options.invalidCredentials ?? 'The credentials you entered are not valid. Check them and try again.';
    }
    if (error.code === 'USERNAME_TAKEN') return 'That username is already taken.';
  }
  return apiErrorMessage(error);
}
