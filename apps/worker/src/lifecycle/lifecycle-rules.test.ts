import { describe, expect, it } from 'vitest';
import { auditRetentionRunKey } from './audit-retention.job.js';
import { deletionScanRunKey, isDeletionDue } from './deletion-scan.job.js';
import { erasureAckRunKey, verifyJournalReadBack } from './erasure-ack.job.js';
import { erasureDbRunKey, mapEraserError } from './erasure-db.job.js';
import { erasureJournalRunKey } from './erasure-journal.job.js';
import { expirySweepRunKey } from './expiry-sweep.job.js';
import {
  BACKOFF_CAP_SECONDS,
  BACKOFF_SQL,
  backoffSecondsForAttempts,
  jobLockKey,
  jobRunKey,
  utcDateBucket,
  utcHourBucket,
} from './job-runner.js';
import { journalEntryFor } from './journal-store.js';
import {
  buildBoundedDeleteSql,
  RETENTION_BATCH_SIZE,
  RETENTION_MAX_BATCHES_PER_TABLE,
  RETENTION_RULES,
  retentionPurgeRunKey,
  retentionTableLockKey,
} from './retention-purge.job.js';

const USER_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('job naming, lock keys and run_key derivation', () => {
  it('derives singleton lock keys and deterministic UTC hour/date buckets', () => {
    expect(jobLockKey('erasure-journal')).toBe('seer:job:erasure-journal');
    expect(jobLockKey('rate-fetch')).toBe('seer:job:rate-fetch');
    expect(utcHourBucket(new Date('2026-12-29T00:00:00.000Z'))).toBe('2026-12-29T00:00Z');
    expect(utcHourBucket(new Date('2026-12-29T23:59:59.999Z'))).toBe('2026-12-29T23:00Z');
    expect(utcDateBucket(new Date('2026-12-29T23:59:59.999Z'))).toBe('2026-12-29');
    expect(jobRunKey('deletion-scan', utcHourBucket(new Date('2026-12-29T12:34:00.000Z')))).toBe(
      'deletion-scan:2026-12-29T12:00Z',
    );
  });

  it('uses UTC hour run keys for sub-daily jobs and UTC date run keys for daily jobs', () => {
    const now = new Date('2026-12-29T12:34:56.000Z');
    expect(deletionScanRunKey(now)).toBe('deletion-scan:2026-12-29T12:00Z');
    expect(erasureJournalRunKey(now)).toBe('erasure-journal:2026-12-29T12:00Z');
    expect(erasureDbRunKey(now)).toBe('erasure-db:2026-12-29T12:00Z');
    expect(erasureAckRunKey(now)).toBe('erasure-ack:2026-12-29T12:00Z');
    expect(expirySweepRunKey(now)).toBe('expiry-sweep:2026-12-29T12:00Z');
    expect(retentionPurgeRunKey(now)).toBe('retention-purge:2026-12-29');
    expect(auditRetentionRunKey(now)).toBe('audit-retention:2026-12-29');
  });
});

describe('attempts-based backoff rule', () => {
  it('waits 60s * 2^(attempts-1) capped at 6 hours', () => {
    expect(backoffSecondsForAttempts(0)).toBe(0);
    expect(backoffSecondsForAttempts(-1)).toBe(0);
    expect(backoffSecondsForAttempts(1)).toBe(60);
    expect(backoffSecondsForAttempts(2)).toBe(120);
    expect(backoffSecondsForAttempts(3)).toBe(240);
    expect(backoffSecondsForAttempts(4)).toBe(480);
    expect(backoffSecondsForAttempts(9)).toBe(15_360);
    expect(backoffSecondsForAttempts(10)).toBe(BACKOFF_CAP_SECONDS);
    expect(backoffSecondsForAttempts(1000)).toBe(BACKOFF_CAP_SECONDS);
    expect(BACKOFF_CAP_SECONDS).toBe(21_600);
  });

  it('mirrors the same rule in SQL for row-claim eligibility', () => {
    expect(BACKOFF_SQL).toContain('attempts = 0');
    expect(BACKOFF_SQL).toContain('power(2');
    expect(BACKOFF_SQL).toContain('21600.0');
    expect(BACKOFF_SQL).toContain('60.0');
  });
});

describe('deletion scan due check', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  it('requires both deletion fields set and the effective time reached', () => {
    expect(
      isDeletionDue(
        {
          deletionRequestedAt: new Date('2026-11-29T12:00:00.000Z'),
          deletionEffectiveAt: new Date('2026-12-29T12:00:00.000Z'),
        },
        now,
      ),
    ).toBe(true);
    expect(
      isDeletionDue(
        {
          deletionRequestedAt: new Date('2026-12-01T12:00:00.000Z'),
          deletionEffectiveAt: new Date('2026-12-31T12:00:00.000Z'),
        },
        now,
      ),
    ).toBe(false);
    expect(isDeletionDue({ deletionRequestedAt: null, deletionEffectiveAt: null }, now)).toBe(false);
    expect(
      isDeletionDue(
        { deletionRequestedAt: null, deletionEffectiveAt: new Date('2026-12-01T00:00:00.000Z') },
        now,
      ),
    ).toBe(false);
  });
});

describe('retention purge bounds and rules', () => {
  it('bounds every purge batch and the number of batches per table per run', () => {
    expect(RETENTION_BATCH_SIZE).toBe(500);
    expect(RETENTION_MAX_BATCHES_PER_TABLE).toBe(20);
    const sql = buildBoundedDeleteSql('sessions', RETENTION_RULES[0]?.where ?? '');
    expect(sql).toContain('DELETE FROM sessions');
    expect(sql).toContain('LIMIT $1');
    expect(sql).toContain('ctid IN');
    expect(() => buildBoundedDeleteSql('sessions; DROP TABLE users', 'true')).toThrow(
      /invalid retention table/,
    );
  });

  it('covers each retained table with the documented window and guard-aligned predicate', () => {
    expect(RETENTION_RULES.map((rule) => rule.table)).toEqual([
      'sessions',
      'trusted_devices',
      'device_reset_requests',
      'recovery_code_attempts',
      'sign_in_attempt_buckets',
      'auth_rate_limits',
      'idempotency_keys',
      'transaction_drafts',
      'privacy_requests',
      'erasure_jobs',
    ]);
    const whereFor = (table: string): string =>
      RETENTION_RULES.find((rule) => rule.table === table)?.where ?? '';
    expect(whereFor('sessions')).toContain("interval '30 days'");
    expect(whereFor('trusted_devices')).toContain("interval '30 days'");
    expect(whereFor('device_reset_requests')).toContain("status <> 'PENDING'");
    expect(whereFor('device_reset_requests')).toContain("interval '30 days'");
    expect(whereFor('recovery_code_attempts')).toContain("interval '30 days'");
    expect(whereFor('sign_in_attempt_buckets')).toContain("interval '30 minutes'");
    expect(whereFor('auth_rate_limits')).toContain("interval '30 days'");
    expect(whereFor('idempotency_keys')).toContain('expires_at <= now()');
    expect(whereFor('transaction_drafts')).toContain("interval '90 days'");
    expect(whereFor('privacy_requests')).toContain('expires_at <= clock_timestamp()');
    expect(whereFor('erasure_jobs')).toContain("state = 'COMPLETE'");
    expect(whereFor('erasure_jobs')).toContain("interval '35 days'");
  });

  it('uses one advisory-lock key per table batch', () => {
    expect(retentionTableLockKey('erasure_jobs')).toBe(
      'seer:job:retention-purge:erasure_jobs',
    );
  });
});

describe('reconciler journal read-back decision logic', () => {
  const requestedAt = new Date('2026-12-29T12:00:00.000Z');
  const entry = journalEntryFor(USER_ID, requestedAt);
  const job = { userId: USER_ID, requestedAt, journalVersion: entry.version };

  it('accepts a matching key, version and payload', () => {
    expect(verifyJournalReadBack(entry, job)).toEqual({ ok: true, entry });
  });

  it('rejects a missing or invalid object', () => {
    expect(verifyJournalReadBack(null, job)).toEqual({ ok: false, code: 'JOURNAL_MISSING' });
    expect(verifyJournalReadBack({ ...entry, extra: 1 }, job)).toEqual({
      ok: false,
      code: 'JOURNAL_INVALID',
    });
  });

  it('rejects a version or payload mismatch', () => {
    expect(verifyJournalReadBack({ ...entry, version: 'v1-other' }, job)).toEqual({
      ok: false,
      code: 'JOURNAL_VERSION_MISMATCH',
    });
    expect(
      verifyJournalReadBack({ ...entry, erasedAt: '2026-12-29T12:00:01.000Z' }, job),
    ).toEqual({ ok: false, code: 'JOURNAL_PAYLOAD_MISMATCH' });
    expect(
      verifyJournalReadBack(
        { ...entry, userId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
        job,
      ),
    ).toMatchObject({ ok: false, code: 'JOURNAL_PAYLOAD_MISMATCH' });
  });
});

describe('eraser error mapping', () => {
  it('maps SE135/SE136 to stable result codes without leaking raw messages', () => {
    expect(mapEraserError(Object.assign(new Error('raw'), { code: 'SE135' }))).toEqual({
      resultCode: 'SE135',
      message: 'erasure job is not JOURNALED',
    });
    expect(mapEraserError(Object.assign(new Error('raw'), { code: 'SE136' }))).toEqual({
      resultCode: 'SE136',
      message: 'erasure job could not be marked DB_ERASED',
    });
    expect(mapEraserError(Object.assign(new Error('boom'), { code: '40001' }))).toEqual({
      resultCode: '40001',
      message: 'boom',
    });
    expect(mapEraserError(new Error('boom'))).toEqual({
      resultCode: 'ERASER_FAILED',
      message: 'boom',
    });
  });
});
