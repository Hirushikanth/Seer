import type {
  Currency,
  Device,
  SessionItem,
  User,
  UserDtoRow,
  Preferences,
} from './auth.types.js';

export function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function normalizePreferences(value: unknown): Preferences {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return { ...(value as Preferences) };
  }
  return {};
}

export function toUserDto(row: UserDtoRow): User {
  return {
    id: row.id,
    username: row.username,
    reportingCurrency: row.reporting_currency.trim() as Currency,
    timeZone: row.time_zone,
    preferences: normalizePreferences(row.preferences),
    createdAt: toIso(row.created_at),
  };
}

export interface SessionListRow {
  id: string;
  created_at: Date;
  last_seen_at: Date;
  device_name: string | null;
}

export function toSessionItem(row: SessionListRow, currentSessionId: string): SessionItem {
  return {
    id: row.id,
    current: row.id === currentSessionId,
    createdAt: toIso(row.created_at),
    lastSeenAt: toIso(row.last_seen_at),
    deviceName: row.device_name,
  };
}

export interface DeviceRow {
  id: string;
  name: string;
  platform: string;
  last_used_at: Date;
  expires_at: Date;
}

export function toDeviceDto(row: DeviceRow, current: boolean): Device {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    current,
    lastUsedAt: toIso(row.last_used_at),
    expiresAt: toIso(row.expires_at),
  };
}
