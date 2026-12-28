import {
  AUTH_LIMIT_ENV,
  DEFAULT_DELETION_USER_LIMIT,
  DEFAULT_DEVICE_RESET_ADDRESS_LIMIT,
  DEFAULT_DEVICE_RESET_DEVICE_LIMIT,
  loadDeletionLimitConfig,
  loadDeviceResetLimitConfig,
} from './auth-limits.js';

describe('auth-limit configuration', () => {
  it('defaults device-reset to 5 per device and 20 per address and deletion to 3 per user', () => {
    expect(loadDeviceResetLimitConfig({})).toEqual({
      deviceLimit: DEFAULT_DEVICE_RESET_DEVICE_LIMIT,
      addressLimit: DEFAULT_DEVICE_RESET_ADDRESS_LIMIT,
    });
    expect(DEFAULT_DEVICE_RESET_DEVICE_LIMIT).toBe(5);
    expect(DEFAULT_DEVICE_RESET_ADDRESS_LIMIT).toBe(20);
    expect(loadDeletionLimitConfig({})).toEqual({ userLimit: DEFAULT_DELETION_USER_LIMIT });
    expect(DEFAULT_DELETION_USER_LIMIT).toBe(3);
    expect(AUTH_LIMIT_ENV).toEqual({
      DEVICE_RESET_DEVICE_LIMIT: 'DEVICE_RESET_DEVICE_LIMIT_PER_HOUR',
      DEVICE_RESET_ADDRESS_LIMIT: 'DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR',
      DELETION_USER_LIMIT: 'PROFILE_DELETION_USER_LIMIT_PER_HOUR',
    });
  });

  it('accepts positive integer env overrides and trims them', () => {
    expect(
      loadDeviceResetLimitConfig({
        DEVICE_RESET_DEVICE_LIMIT_PER_HOUR: '2',
        DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR: ' 7 ',
      }),
    ).toEqual({ deviceLimit: 2, addressLimit: 7 });
    expect(
      loadDeletionLimitConfig({ PROFILE_DELETION_USER_LIMIT_PER_HOUR: '1' }),
    ).toEqual({ userLimit: 1 });
  });

  it('rejects invalid overrides', () => {
    expect(() =>
      loadDeviceResetLimitConfig({ DEVICE_RESET_DEVICE_LIMIT_PER_HOUR: '0' }),
    ).toThrow(/DEVICE_RESET_DEVICE_LIMIT_PER_HOUR/);
    expect(() =>
      loadDeviceResetLimitConfig({ DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR: 'abc' }),
    ).toThrow(/DEVICE_RESET_ADDRESS_LIMIT_PER_HOUR/);
    expect(() =>
      loadDeletionLimitConfig({ PROFILE_DELETION_USER_LIMIT_PER_HOUR: '1.5' }),
    ).toThrow(/PROFILE_DELETION_USER_LIMIT_PER_HOUR/);
  });
});
