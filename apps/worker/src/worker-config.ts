// Worker configuration parsed from environment variables. The worker only ever reads
// LIFECYCLE_WORKER_DATABASE_URL for database access; DATABASE_URL is the owner credential
// and must never be used by the running worker.

import { hostname } from 'node:os';
import {
  DEFAULT_RATE_PROVIDER_BASE_URL,
  DEFAULT_RATE_PROVIDER_TIMEOUT_MS,
} from './rates/frankfurter-provider.js';
import { DEFAULT_RATE_FETCH_HORIZON_DAYS } from './rates/rate-fetch.job.js';

export const DEFAULT_RATE_FETCH_INTERVAL_MS = 86_400_000;

export interface WorkerConfig {
  readonly enabled: boolean;
  readonly databaseUrl: string | null;
  readonly workerId: string;
  readonly intervalMs: number;
  readonly horizonDays: number;
  readonly providerBaseUrl: string;
  readonly providerTimeoutMs: number;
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

export function defaultWorkerId(): string {
  return `worker-${hostname()}-${process.pid}`;
}

export function parseWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const enabled = parseBoolean(env['RATE_FETCH_ENABLED'], 'RATE_FETCH_ENABLED', true);
  const databaseUrl = env['LIFECYCLE_WORKER_DATABASE_URL']?.trim() || null;
  const ownerUrl = env['DATABASE_URL']?.trim() || null;
  if (databaseUrl !== null && ownerUrl !== null && databaseUrl === ownerUrl) {
    throw new Error(
      'LIFECYCLE_WORKER_DATABASE_URL must not equal the owner DATABASE_URL credential',
    );
  }
  if (enabled && databaseUrl === null) {
    throw new Error(
      'LIFECYCLE_WORKER_DATABASE_URL is required when RATE_FETCH_ENABLED is true',
    );
  }
  const workerId = env['WORKER_ID']?.trim() || defaultWorkerId();
  if (workerId.length > 200) throw new Error('WORKER_ID must be at most 200 characters');

  return {
    enabled,
    databaseUrl,
    workerId,
    intervalMs: parseInteger(
      env['RATE_FETCH_INTERVAL_MS'],
      'RATE_FETCH_INTERVAL_MS',
      DEFAULT_RATE_FETCH_INTERVAL_MS,
      { min: 1, max: 31_536_000_000 },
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
  };
}
