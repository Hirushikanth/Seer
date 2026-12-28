// Request-shape guards for the M6 security calls: every request body must carry EXACTLY the
// contract keys (unknown fields are 422 at the API) and device-auth calls must suppress the
// global session-expired/suspended events.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiDelete, apiGet, apiPost, apiPostDownload } from '../../../lib/api-client';
import {
  cancelDeviceReset,
  changePassword,
  completeDeviceReset,
  createTrustedDevice,
  exportProfileData,
  fetchDeviceReset,
  fetchSessions,
  fetchTrustedDevices,
  reauthenticate,
  regenerateRecoveryCodes,
  requestDeviceReset,
  requestProfileDeletion,
  revokeSession,
  revokeTrustedDevice,
} from './security-api';

vi.mock('../../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPost: vi.fn(),
    apiDelete: vi.fn(),
    apiPostDownload: vi.fn(),
  };
});

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  vi.mocked(apiDelete).mockReset();
  vi.mocked(apiPostDownload).mockReset();
  vi.mocked(apiGet).mockResolvedValue({} as never);
  vi.mocked(apiPost).mockResolvedValue({} as never);
  vi.mocked(apiDelete).mockResolvedValue(undefined as never);
  vi.mocked(apiPostDownload).mockResolvedValue({
    blob: new Blob(),
    filename: 'x',
    contentType: null,
  });
});

describe('security-api trusted-device calls', () => {
  it('creates a device with exactly {name, platform} and no options', async () => {
    await createTrustedDevice({ name: 'Home laptop', platform: 'macOS' });
    const call = vi.mocked(apiPost).mock.calls.at(-1);
    expect(call).toHaveLength(2);
    expect(call?.[0]).toBe('/trusted-devices');
    expect(call?.[1]).toEqual({ name: 'Home laptop', platform: 'macOS' });
    expect(Object.keys(call?.[1] as object).sort()).toEqual(['name', 'platform']);
  });

  it('lists and revokes trusted devices by path', async () => {
    await fetchTrustedDevices();
    expect(apiGet).toHaveBeenCalledWith('/trusted-devices');
    await revokeTrustedDevice('dev/1');
    expect(apiDelete).toHaveBeenCalledWith('/trusted-devices/dev%2F1');
    expect(vi.mocked(apiDelete).mock.calls.at(-1)).toHaveLength(1);
  });
});

describe('security-api device-reset calls', () => {
  it('requests a reset with no body and skips session events', async () => {
    await requestDeviceReset();
    const call = vi.mocked(apiPost).mock.calls.at(-1);
    expect(call).toHaveLength(3);
    expect(call?.[0]).toBe('/auth/device-reset');
    expect(call?.[1]).toBeUndefined();
    expect(call?.[2]).toEqual({ skipSessionEvents: true });
  });

  it('reads reset status with skipSessionEvents', async () => {
    await fetchDeviceReset();
    const call = vi.mocked(apiGet).mock.calls.at(-1);
    expect(call).toHaveLength(2);
    expect(call?.[0]).toBe('/auth/device-reset');
    expect(call?.[1]).toEqual({ skipSessionEvents: true });
  });

  it('cancels a reset with DELETE /device-reset and no body or options', async () => {
    await cancelDeviceReset();
    const call = vi.mocked(apiDelete).mock.calls.at(-1);
    expect(call).toHaveLength(1);
    expect(call?.[0]).toBe('/device-reset');
  });

  it('completes a reset with exactly {newPassword} and skips session events', async () => {
    await completeDeviceReset({ newPassword: 'a long enough passphrase' });
    const call = vi.mocked(apiPost).mock.calls.at(-1);
    expect(call).toHaveLength(3);
    expect(call?.[0]).toBe('/auth/device-reset/complete');
    expect(call?.[1]).toEqual({ newPassword: 'a long enough passphrase' });
    expect(Object.keys(call?.[1] as object)).toEqual(['newPassword']);
    expect(call?.[2]).toEqual({ skipSessionEvents: true });
  });
});

describe('security-api deletion and reauth calls', () => {
  it('requests profile deletion with exactly {password, confirm} and no options', async () => {
    await requestProfileDeletion({ password: 'current password', confirm: 'DELETE MY ACCOUNT' });
    const call = vi.mocked(apiPost).mock.calls.at(-1);
    expect(call).toHaveLength(2);
    expect(call?.[0]).toBe('/profile/deletion');
    expect(call?.[1]).toEqual({ password: 'current password', confirm: 'DELETE MY ACCOUNT' });
    expect(Object.keys(call?.[1] as object).sort()).toEqual(['confirm', 'password']);
  });

  it('reauthenticates with exactly {password}', async () => {
    await reauthenticate({ password: 'current password' });
    const call = vi.mocked(apiPost).mock.calls.at(-1);
    expect(call).toHaveLength(2);
    expect(call?.[0]).toBe('/session/reauth');
    expect(call?.[1]).toEqual({ password: 'current password' });
    expect(Object.keys(call?.[1] as object)).toEqual(['password']);
  });
});

describe('security-api existing session/security calls keep their shapes', () => {
  it('wires sessions, password, recovery codes and export', async () => {
    await fetchSessions();
    expect(apiGet).toHaveBeenCalledWith('/sessions');
    await revokeSession('s/1');
    expect(apiDelete).toHaveBeenCalledWith('/sessions/s%2F1');

    await changePassword({ currentPassword: 'old', newPassword: 'new' });
    expect(apiPost).toHaveBeenCalledWith('/security/password', {
      currentPassword: 'old',
      newPassword: 'new',
    });
    await regenerateRecoveryCodes({ password: 'old' });
    expect(apiPost).toHaveBeenCalledWith('/security/recovery-codes', { password: 'old' });

    await exportProfileData('csv');
    expect(apiPostDownload).toHaveBeenCalledWith('/profile/export', { format: 'csv' });
  });
});
