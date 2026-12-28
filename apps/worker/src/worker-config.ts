// Worker configuration parsed from environment variables. The worker reads three role-specific
// credentials (LIFECYCLE_WORKER_DATABASE_URL, ERASER_DATABASE_URL, AUDIT_MAINTENANCE_DATABASE_URL);
// DATABASE_URL is the owner credential and must never be used by the running worker.

import { hostname } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RATE_PROVIDER_BASE_URL,
  DEFAULT_RATE_PROVIDER_TIMEOUT_MS,
} from './rates/frankfurter-provider.js';
import { DEFAULT_RATE_FETCH_HORIZON_DAYS } from './rates/rate-fetch.job.js';

export const DEFAULT_RATE_FETCH_INTERVAL_MS = 86_400_000;

// Contract cadences (architecture section 9.1).
export const DEFAULT_DELETION_SCAN_INTERVAL_MS = 3_600_000;
export const DEFAULT_ERASURE_JOURNAL_INTERVAL_MS = 300_000;
export const DEFAULT_ERASURE_DB_INTERVAL_MS = 300_000;
export const DEFAULT_ERASURE_ACK_INTERVAL_MS = 900_000;
export const DEFAULT_EXPIRY_SWEEP_INTERVAL_MS = 3_600_000;
export const DEFAULT_RETENTION_PURGE_INTERVAL_MS = 86_400_000;
export const DEFAULT_AUDIT_RETENTION_INTERVAL_MS = 86_400_000;

export const DEFAULT_JOURNAL_DIR = 'var/erasure-journal';

export interface WorkerConfig {
  readonly enabled: boolean;
  readonly databaseUrl: string | null;
  readonly eraserDatabaseUrl: string | null;
  readonly auditMaintenanceDatabaseUrl: string | null;
  readonly journalDir: string;
  readonly workerId: string;
  readonly intervalMs: number;
  readonly horizonDays: number;
  readonly providerBaseUrl: string;
  readonly providerTimeoutMs: number;
  readonly deletionScanIntervalMs: number;
  readonly erasureJournalIntervalMs: number;
  readonly erasureDbIntervalMs: number;
  readonly erasureAckIntervalMs: number;
  readonly expirySweepIntervalMs: number;
  readonly retentionPurgeIntervalMs: number;
  readonly auditRetentionIntervalMs: number;
}

function parseBoolean(raw: string | undefined, name: string, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be "true" or "false"`);
}

function parseInteger(
  raw: string | undefined,
  name: string,
  fallback: number,
  options: { min?: number; max?: number } = {},
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be a positive integer`);
  const value = Number(raw.trim());
  const min = options.min ?? 1;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseBaseUrl(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_RATE_PROVIDER_BASE_URL;
  const value = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('RATE_PROVIDER_BASE_URL must be a valid http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('RATE_PROVIDER_BASE_URL must use http or https');
  }
  return value.replace(/\/+$/, '');
}

function parseRoleUrl(
  raw: string | undefined,
  name: string,
  ownerUrl: string | null,
): string | null {
  const value = raw?.trim() || null;
  if (value !== null && ownerUrl !== null && value === ownerUrl) {
    throw new Error(`${name} must not equal the owner DATABASE_URL credential`);
  }
  return value;
}

export function defaultWorkerId(): string {
  return `worker-${hostname()}-${process.pid}`;
}

export function parseWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const enabled = parseBoolean(env['RATE_FETCH_ENABLED'], 'RATE_FETCH_ENABLED', true);
  const ownerUrl = env['DATABASE_URL']?.trim() || null;
  const databaseUrl = parseRoleUrl(
    env['LIFECYCLE_WORKER_DATABASE_URL'],
    'LIFECYCLE_WORKER_DATABASE_URL',
    ownerUrl,
  );
  const eraserDatabaseUrl = parseRoleUrl(
    env['ERASER_DATABASE_URL'],
    'ERASER_DATABASE_URL',
    ownerUrl,
  );
  const auditMaintenanceDatabaseUrl = parseRoleUrl(
    env['AUDIT_MAINTENANCE_DATABASE_URL'],
    'AUDIT_MAINTENANCE_DATABASE_URL',
    ownerUrl,
  );
  if (enabled && databaseUrl === null) {
    throw new Error(
      'LIFECYCLE_WORKER_DATABASE_URL is required when RATE_FETCH_ENABLED is true',
    );
  }
  if (enabled && eraserDatabaseUrl === null) {
    throw new Error('ERASER_DATABASE_URL is required when RATE_FETCH_ENABLED is true');
  }
  if (enabled && auditMaintenanceDatabaseUrl === null) {
    throw new Error(
      'AUDIT_MAINTENANCE_DATABASE_URL is required when RATE_FETCH_ENABLED is true',
    );
  }
  if (
    eraserDatabaseUrl !== null &&
    databaseUrl !== null &&
    eraserDatabaseUrl === databaseUrl
  ) {
    throw new Error('ERASER_DATABASE_URL must use the dedicated eraser login, not lifecycle_worker');
  }
  if (
    auditMaintenanceDatabaseUrl !== null &&
    (auditMaintenanceDatabaseUrl === databaseUrl ||
      auditMaintenanceDatabaseUrl === eraserDatabaseUrl)
  ) {
    throw new Error(
      'AUDIT_MAINTENANCE_DATABASE_URL must use the dedicated audit_maintenance login',
    );
  }

  const workerId = env['WORKER_ID']?.trim() || defaultWorkerId();
  if (workerId.length > 200) throw new Error('WORKER_ID must be at most 200 characters');

  const journalDirRaw = env['SEER_JOURNAL_DIR']?.trim();
  if (journalDirRaw !== undefined && journalDirRaw.length > 0 && journalDirRaw.includes('\0')) {
    throw new Error('SEER_JOURNAL_DIR is invalid');
  }
  const journalDir = path.resolve(
    process.cwd(),
    journalDirRaw && journalDirRaw.length > 0 ? journalDirRaw : DEFAULT_JOURNAL_DIR,
  );

  const intervalBounds = { min: 1, max: 31_536_000_000 };

  return {
    enabled,
    databaseUrl,
    eraserDatabaseUrl,
    auditMaintenanceDatabaseUrl,
    journalDir,
    workerId,
    intervalMs: parseInteger(
      env['RATE_FETCH_INTERVAL_MS'],
      'RATE_FETCH_INTERVAL_MS',
      DEFAULT_RATE_FETCH_INTERVAL_MS,
      intervalBounds,
    ),
    horizonDays: parseInteger(
      env['RATE_FETCH_HORIZON_DAYS'],
      'RATE_FETCH_HORIZON_DAYS',
      DEFAULT_RATE_FETCH_HORIZON_DAYS,
      { min: 1, max: 3650 },
    ),
    providerBaseUrl: parseBaseUrl(env['RATE_PROVIDER_BASE_URL']),
    providerTimeoutMs: parseInteger(
      env['RATE_PROVIDER_TIMEOUT_MS'],
      'RATE_PROVIDER_TIMEOUT_MS',
      DEFAULT_RATE_PROVIDER_TIMEOUT_MS,
      { min: 1, max: 600_000 },
    ),
    deletionScanIntervalMs: parseInteger(
      env['DELETION_SCAN_INTERVAL_MS'],
      'DELETION_SCAN_INTERVAL_MS',
      DEFAULT_DELETION_SCAN_INTERVAL_MS,
      intervalBounds,
    ),
    erasureJournalIntervalMs: parseInteger(
      env['ERASURE_JOURNAL_INTERVAL_MS'],
      'ERASURE_JOURNAL_INTERVAL_MS',
      DEFAULT_ERASURE_JOURNAL_INTERVAL_MS,
      intervalBounds,
    ),
    erasureDbIntervalMs: parseInteger(
      env['ERASURE_DB_INTERVAL_MS'],
      'ERASURE_DB_INTERVAL_MS',
      DEFAULT_ERASURE_DB_INTERVAL_MS,
      intervalBounds,
    ),
    erasureAckIntervalMs: parseInteger(
      env['ERASURE_ACK_INTERVAL_MS'],
      'ERASURE_ACK_INTERVAL_MS',
      DEFAULT_ERASURE_ACK_INTERVAL_MS,
      intervalBounds,
    ),
    expirySweepIntervalMs: parseInteger(
      env['EXPIRY_SWEEP_INTERVAL_MS'],
      'EXPIRY_SWEEP_INTERVAL_MS',
      DEFAULT_EXPIRY_SWEEP_INTERVAL_MS,
      intervalBounds,
    ),
    retentionPurgeIntervalMs: parseInteger(
      env['RETENTION_PURGE_INTERVAL_MS'],
      'RETENTION_PURGE_INTERVAL_MS',
      DEFAULT_RETENTION_PURGE_INTERVAL_MS,
      intervalBounds,
    ),
    auditRetentionIntervalMs: parseInteger(
      env['AUDIT_RETENTION_INTERVAL_MS'],
      'AUDIT_RETENTION_INTERVAL_MS',
      DEFAULT_AUDIT_RETENTION_INTERVAL_MS,
      intervalBounds,
    ),
  };
}
