import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RATE_FETCH_INTERVAL_MS,
  defaultWorkerId,
  parseWorkerConfig,
} from './worker-config.js';
import { startWorker } from './main.js';

const workerUrl = 'postgresql://seer_lifecycle_worker:pw@127.0.0.1:5432/seer';
const ownerUrl = 'postgresql://seer:ownerpw@127.0.0.1:5432/seer';

describe('worker configuration', () => {
  it('uses documented defaults and requires only the worker credential when enabled', () => {
    const config = parseWorkerConfig({ LIFECYCLE_WORKER_DATABASE_URL: workerUrl });
    expect(config.enabled).toBe(true);
    expect(config.databaseUrl).toBe(workerUrl);
    expect(config.intervalMs).toBe(DEFAULT_RATE_FETCH_INTERVAL_MS);
    expect(config.horizonDays).toBe(30);
    expect(config.providerBaseUrl).toBe('https://api.frankfurter.dev/v2');
    expect(config.providerTimeoutMs).toBe(10_000);
    expect(config.workerId).toMatch(/^worker-.+-\d+$/);
    expect(defaultWorkerId()).toMatch(/^worker-/);
  });

  it('parses overrides and the disabled flag without a database URL', () => {
    const config = parseWorkerConfig({
      RATE_FETCH_ENABLED: 'false',
      RATE_FETCH_INTERVAL_MS: '60000',
      RATE_FETCH_HORIZON_DAYS: '7',
      RATE_PROVIDER_BASE_URL: 'https://rates.example.test/v2/',
      RATE_PROVIDER_TIMEOUT_MS: '2500',
      WORKER_ID: 'worker-test-1',
    });
    expect(config).toMatchObject({
      enabled: false,
      databaseUrl: null,
      intervalMs: 60_000,
      horizonDays: 7,
      providerBaseUrl: 'https://rates.example.test/v2',
      providerTimeoutMs: 2_500,
      workerId: 'worker-test-1',
    });
  });

  it('never falls back to the owner DATABASE_URL and rejects bad values', () => {
    expect(() => parseWorkerConfig({ DATABASE_URL: ownerUrl })).toThrow(
      /LIFECYCLE_WORKER_DATABASE_URL is required/,
    );
    expect(() =>
      parseWorkerConfig({ LIFECYCLE_WORKER_DATABASE_URL: ownerUrl, DATABASE_URL: ownerUrl }),
    ).toThrow(/must not equal/);
    expect(() =>
      parseWorkerConfig({ LIFECYCLE_WORKER_DATABASE_URL: workerUrl, RATE_FETCH_ENABLED: 'yes' }),
    ).toThrow(/RATE_FETCH_ENABLED/);
    expect(() =>
      parseWorkerConfig({ LIFECYCLE_WORKER_DATABASE_URL: workerUrl, RATE_FETCH_INTERVAL_MS: '0' }),
    ).toThrow(/RATE_FETCH_INTERVAL_MS/);
    expect(() =>
      parseWorkerConfig({
        LIFECYCLE_WORKER_DATABASE_URL: workerUrl,
        RATE_PROVIDER_BASE_URL: 'ftp://bad',
      }),
    ).toThrow(/RATE_PROVIDER_BASE_URL/);
  });

  it('disabled entrypoint logs and returns without connecting or scheduling forever', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await startWorker({ RATE_FETCH_ENABLED: 'false' });
      const lines = log.mock.calls.map((call) => String(call[0]));
      expect(lines[0]).toMatch(/^Seer worker heartbeat at /);
      expect(lines.some((line) => /RATE_FETCH_ENABLED=false/.test(line))).toBe(true);
    } finally {
      log.mockRestore();
    }
  });
});
