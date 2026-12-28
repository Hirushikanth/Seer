// Security and data-rights endpoints (docs/planning/07-API-Contract.md section 7 Session and
// security / Profile). Session and security routes exist since M1 and take no Idempotency-Key.
import {
  apiDelete,
  apiGet,
  apiPost,
  apiPostDownload,
  type DownloadResult,
} from '../../../lib/api-client';
import type {
  DeviceList,
  ExportFormat,
  PasswordChange,
  PasswordConfirm,
  RecoveryCodes,
  Rotated,
  SessionList,
} from '../../../lib/types';

export const SESSIONS_QUERY_KEY = ['security', 'sessions'] as const;
export const TRUSTED_DEVICES_QUERY_KEY = ['security', 'trusted-devices'] as const;

export function fetchSessions(): Promise<SessionList> {
  return apiGet<SessionList>('/sessions');
}

export function revokeSession(id: string): Promise<void> {
  return apiDelete<void>(`/sessions/${encodeURIComponent(id)}`);
}

export function fetchTrustedDevices(): Promise<DeviceList> {
  return apiGet<DeviceList>('/trusted-devices');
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

export function exportProfileData(format: ExportFormat): Promise<DownloadResult> {
  return apiPostDownload('/profile/export', { format });
}
