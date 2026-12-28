// Identity endpoints (docs/planning/07-API-Contract.md section 7 Authentication, Session).
// These calls suppress the global session-expired/suspended events so auth screens can show
// inline 401/423/429 messaging; the session provider interprets bootstrap 401/423 itself.
import { apiDelete, apiGet, apiPost } from './api-client';
import type {
  RecoveryCodes,
  RecoveryRequest,
  SessionView,
  SigninRequest,
  SigninResult,
  SignupRequest,
  SignupResult,
} from './types';

export function signUp(body: SignupRequest): Promise<SignupResult> {
  return apiPost<SignupResult>('/auth/signup', body, { skipSessionEvents: true });
}

export function signIn(body: SigninRequest): Promise<SigninResult> {
  return apiPost<SigninResult>('/auth/signin', body, { skipSessionEvents: true });
}

export function recoverAccount(body: RecoveryRequest): Promise<RecoveryCodes> {
  return apiPost<RecoveryCodes>('/auth/recovery', body, { skipSessionEvents: true });
}

export function fetchSession(): Promise<SessionView> {
  return apiGet<SessionView>('/session', { skipSessionEvents: true });
}

export function endSession(): Promise<void> {
  return apiDelete<void>('/session', { skipSessionEvents: true });
}
