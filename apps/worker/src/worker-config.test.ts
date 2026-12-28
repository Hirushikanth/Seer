import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUDIT_RETENTION_INTERVAL_MS,
  DEFAULT_DELETION_SCAN_INTERVAL_MS,
  DEFAULT_ERASURE_ACK_INTERVAL_MS,
  DEFAULT_ERASURE_DB_INTERVAL_MS,
  DEFAULT_ERASURE_JOURNAL_INTERVAL_MS,
  DEFAULT_EXPIRY_SWEEP_INTERVAL_MS,
  DEFAULT_JOURNAL_DIR,
  DEFAULT_RATE_FETCH_INTERVAL_MS,
  DEFAULT_RETENTION_PURGE_INTERVAL_MS,
  defaultWorkerId,
  parseWorkerConfig,
} from './worker-config.js';
import { startWorker } from './main.js';

const workerUrl = 'postgresql://seer_lifecycle_worker:pw@127.0.0.1:5432/seer';
const eraserUrl = 'postgresql://seer_eraser:pw@127.0.0.1:5432/seer';
const auditUrl = 'postgresql://seer_audit_maintenance:pw@127.0.0.1:5432/seer';
const ownerUrl = 'postgresql://seer:ownerpw@127.0.0.1:5432/seer';
const baseEnv = {
  LIFECYCLE_WORKER_DATABASE_URL: workerUrl,
  ERASER_DATABASE_URL: eraserUrl,
  AUDIT_MAINTENANCE_DATABASE_URL: auditUrl,
};

describe('worker configuration', () => {
  it('uses documented defaults and requires only role credentials when enabled', () => {
    const config = parseWorkerConfig(baseEnv);
    expect(config.enabled).toBe(true);
    expect(config.databaseUrl).toBe(workerUrl);
    expect(config.eraserDatabaseUrl).toBe(eraserUrl);
    expect(config.auditMaintenanceDatabaseUrl).toBe(auditUrl);
    expect(config.journalDir).toBe(path.resolve(process.cwd(), DEFAULT_JOURNAL_DIR));
    expect(config.intervalMs).toBe(DEFAULT_RATE_FETCH_INTERVAL_MS);
    expect(config.horizonDays).toBe(30);
    expect(config.providerBaseUrl).toBe('https://api.frankfurter.dev/v2');
    expect(config.providerTimeoutMs).toBe(10_000);
    expect(config.deletionScanIntervalMs).toBe(DEFAULT_DELETION_SCAN_INTERVAL_MS);
    expect(DEFAULT_DELETION_SCAN_INTERVAL_MS).toBe(3_600_000);
    expect(config.erasureJournalIntervalMs).toBe(DEFAULT_ERASURE_JOURNAL_INTERVAL_MS);
    expect(DEFAULT_ERASURE_JOURNAL_INTERVAL_MS).toBe(300_000);
    expect(config.erasureDbIntervalMs).toBe(DEFAULT_ERASURE_DB_INTERVAL_MS);
    expect(DEFAULT_ERASURE_DB_INTERVAL_MS).toBe(300_000);
    expect(config.erasureAckIntervalMs).toBe(DEFAULT_ERASURE_ACK_INTERVAL_MS);
    expect(DEFAULT_ERASURE_ACK_INTERVAL_MS).toBe(900_000);
    expect(config.expirySweepIntervalMs).toBe(DEFAULT_EXPIRY_SWEEP_INTERVAL_MS);
    expect(DEFAULT_EXPIRY_SWEEP_INTERVAL_MS).toBe(3_600_000);
    expect(config.retentionPurgeIntervalMs).toBe(DEFAULT_RETENTION_PURGE_INTERVAL_MS);
    expect(DEFAULT_RETENTION_PURGE_INTERVAL_MS).toBe(86_400_000);
    expect(config.auditRetentionIntervalMs).toBe(DEFAULT_AUDIT_RETENTION_INTERVAL_MS);
    expect(DEFAULT_AUDIT_RETENTION_INTERVAL_MS).toBe(86_400_000);
    expect(config.workerId).toMatch(/^worker-.+-\d+$/);
    expect(defaultWorkerId()).toMatch(/^worker-/);
  });

  it('parses overrides and the disabled flag without database URLs', () => {
    const config = parseWorkerConfig({
      RATE_FETCH_ENABLED: 'false',
      RATE_FETCH_INTERVAL_MS: '60000',
      RATE_FETCH_HORIZON_DAYS: '7',
      RATE_PROVIDER_BASE_URL: 'https://rates.example.test/v2/',
      RATE_PROVIDER_TIMEOUT_MS: '2500',
      WORKER_ID: 'worker-test-1',
      SEER_JOURNAL_DIR: '/tmp/custom-journal',
      DELETION_SCAN_INTERVAL_MS: '1000',
      ERASURE_JOURNAL_INTERVAL_MS: '2000',
      ERASURE_DB_INTERVAL_MS: '3000',
      ERASURE_ACK_INTERVAL_MS: '4000',
      EXPIRY_SWEEP_INTERVAL_MS: '5000',
      RETENTION_PURGE_INTERVAL_MS: '6000',
      AUDIT_RETENTION_INTERVAL_MS: '7000',
    });
    expect(config).toMatchObject({
      enabled: false,
      databaseUrl: null,
      eraserDatabaseUrl: null,
      auditMaintenanceDatabaseUrl: null,
      journalDir: '/tmp/custom-journal',
      intervalMs: 60_000,
      horizonDays: 7,
      providerBaseUrl: 'https://rates.example.test/v2',
      providerTimeoutMs: 2_500,
      workerId: 'worker-test-1',
      deletionScanIntervalMs: 1000,
      erasureJournalIntervalMs: 2000,
      erasureDbIntervalMs: 3000,
      erasureAckIntervalMs: 4000,
      expirySweepIntervalMs: 5000,
      retentionPurgeIntervalMs: 6000,
      auditRetentionIntervalMs: 7000,
    });
  });

  it('never falls back to the owner DATABASE_URL and rejects bad values', () => {
    expect(() => parseWorkerConfig({ DATABASE_URL: ownerUrl })).toThrow(
      /LIFECYCLE_WORKER_DATABASE_URL is required/,
    );
    expect(() =>
      parseWorkerConfig({
        ...baseEnv,
        LIFECYCLE_WORKER_DATABASE_URL: ownerUrl,
        DATABASE_URL: ownerUrl,
      }),
    ).toThrow(/must not equal/);
    expect(() =>
      parseWorkerConfig({
        LIFECYCLE_WORKER_DATABASE_URL: workerUrl,
        AUDIT_MAINTENANCE_DATABASE_URL: auditUrl,
      }),
    ).toThrow(/ERASER_DATABASE_URL is required/);
    expect(() =>
      parseWorkerConfig({
        LIFECYCLE_WORKER_DATABASE_URL: workerUrl,
        ERASER_DATABASE_URL: eraserUrl,
      }),
    ).toThrow(/AUDIT_MAINTENANCE_DATABASE_URL is required/);
    expect(() =>
      parseWorkerConfig({ ...baseEnv, ERASER_DATABASE_URL: workerUrl }),
    ).toThrow(/dedicated eraser login/);
    expect(() =>
      parseWorkerConfig({
        ...baseEnv,
        AUDIT_MAINTENANCE_DATABASE_URL: eraserUrl,
      }),
    ).toThrow(/dedicated audit_maintenance login/);
    expect(() =>
      parseWorkerConfig({ ...baseEnv, RATE_FETCH_ENABLED: 'yes' }),
    ).toThrow(/RATE_FETCH_ENABLED/);
    expect(() =>
      parseWorkerConfig({ ...baseEnv, RATE_FETCH_INTERVAL_MS: '0' }),
    ).toThrow(/RATE_FETCH_INTERVAL_MS/);
    expect(() =>
      parseWorkerConfig({ ...baseEnv, DELETION_SCAN_INTERVAL_MS: 'abc' }),
    ).toThrow(/DELETION_SCAN_INTERVAL_MS/);
    expect(() =>
      parseWorkerConfig({ ...baseEnv, RATE_PROVIDER_BASE_URL: 'ftp://bad' }),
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
