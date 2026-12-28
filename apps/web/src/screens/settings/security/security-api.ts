// Security and data-rights endpoints (docs/planning/07-API-Contract.md section 7 Session and
// security / Profile / Authentication). Session and security routes take no Idempotency-Key.
// Device-reset calls are Device-auth routes: a missing device cookie returns 401 UNAUTHENTICATED
// for the DEVICE, not the session, so they skip the global session-expired/suspended events and
// the screen explains that device trust is required instead of signing the user out.
import {
  apiDelete,
  apiGet,
  apiPost,
  apiPostDownload,
  type DownloadResult,
} from '../../../lib/api-client';
import type {
  Deletion,
  DeletionRequest,
  Device,
  DeviceCreate,
  DeviceList,
  DeviceReset,
  DeviceResetComplete,
  ExportFormat,
  PasswordChange,
  PasswordConfirm,
  Reauth,
  RecoveryCodes,
  Rotated,
  SessionList,
} from '../../../lib/types';

export const SESSIONS_QUERY_KEY = ['security', 'sessions'] as const;
export const TRUSTED_DEVICES_QUERY_KEY = ['security', 'trusted-devices'] as const;
export const DEVICE_RESET_QUERY_KEY = ['security', 'device-reset'] as const;

export function fetchSessions(): Promise<SessionList> {
  return apiGet<SessionList>('/sessions');
}

export function revokeSession(id: string): Promise<void> {
  return apiDelete<void>(`/sessions/${encodeURIComponent(id)}`);
}

export function fetchTrustedDevices(): Promise<DeviceList> {
  return apiGet<DeviceList>('/trusted-devices');
}

export function createTrustedDevice(body: DeviceCreate): Promise<Device> {
  return apiPost<Device>('/trusted-devices', body);
}

export function revokeTrustedDevice(id: string): Promise<void> {
  return apiDelete<void>(`/trusted-devices/${encodeURIComponent(id)}`);
}

export function changePassword(body: PasswordChange): Promise<Rotated> {
  return apiPost<Rotated>('/security/password', body);
}

export function regenerateRecoveryCodes(body: PasswordConfirm): Promise<RecoveryCodes> {
  return apiPost<RecoveryCodes>('/security/recovery-codes', body);
}

/** POST /session/reauth: verifies the password and rotates the CSRF token in place. */
export function reauthenticate(body: PasswordConfirm): Promise<Reauth> {
  return apiPost<Reauth>('/session/reauth', body);
}

/** POST /auth/device-reset: no request body. Returns the existing or new PENDING request. */
export function requestDeviceReset(): Promise<DeviceReset> {
  return apiPost<DeviceReset>('/auth/device-reset', undefined, { skipSessionEvents: true });
}

/** GET /auth/device-reset: latest request for this device's user (404 NOT_FOUND if none). */
export function fetchDeviceReset(): Promise<DeviceReset> {
  return apiGet<DeviceReset>('/auth/device-reset', { skipSessionEvents: true });
}

/** DELETE /device-reset: cancel a pending reset from an older reauthenticated session. */
export function cancelDeviceReset(): Promise<void> {
  return apiDelete<void>('/device-reset');
}

/** POST /auth/device-reset/complete: set a new password from the requesting device. */
export function completeDeviceReset(body: DeviceResetComplete): Promise<RecoveryCodes> {
  return apiPost<RecoveryCodes>('/auth/device-reset/complete', body, {
    skipSessionEvents: true,
  });
}

/** POST /profile/deletion: schedule deletion in 30 days; revokes credentials and clears cookies. */
export function requestProfileDeletion(body: DeletionRequest): Promise<Deletion> {
  return apiPost<Deletion>('/profile/deletion', body);
}

export function exportProfileData(format: ExportFormat): Promise<DownloadResult> {
  return apiPostDownload('/profile/export', { format });
}
