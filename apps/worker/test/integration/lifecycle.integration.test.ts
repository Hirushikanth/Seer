import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAuditMaintenancePool,
  createEraserPool,
  createWorkerPool,
} from '../../src/db/worker-pool.js';
import { runAuditRetentionJob } from '../../src/lifecycle/audit-retention.job.js';
import { runDeletionScanJob } from '../../src/lifecycle/deletion-scan.job.js';
import { runErasureAckJob } from '../../src/lifecycle/erasure-ack.job.js';
import { runErasureDbJob } from '../../src/lifecycle/erasure-db.job.js';
import { runErasureJournalJob } from '../../src/lifecycle/erasure-journal.job.js';
import { runExpirySweepJob } from '../../src/lifecycle/expiry-sweep.job.js';
import {
  FilesystemJournalStore,
  JournalStoreError,
  journalEntryFor,
  type JournalEntry,
  type JournalReceipt,
  type JournalStore,
} from '../../src/lifecycle/journal-store.js';
import { runRetentionPurgeJob } from '../../src/lifecycle/retention-purge.job.js';

const envFile = process.env['SEER_WORKER_TEST_ENV_FILE'];
if (envFile) process.loadEnvFile(envFile);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required; run integration tests through apps/worker/test/integration/run.sh`,
    );
  }
  return value;
}

const ownerUrl = requireEnv('SEER_TEST_DB_OWNER_URL');
const workerUrl = requireEnv('SEER_TEST_DB_LIFECYCLE_WORKER_URL');
const eraserUrl = requireEnv('SEER_TEST_DB_ERASER_URL');
const auditMaintenanceUrl = requireEnv('SEER_TEST_DB_AUDIT_MAINTENANCE_URL');
const WORKER_ID = 'worker-int-lifecycle';

let pool: pg.Pool;
let eraserPool: pg.Pool;
let auditPool: pg.Pool;
let journalDir: string;
let journalStore: FilesystemJournalStore;

async function withOwner<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

type IntegrationRole = 'lifecycle_worker' | 'eraser' | 'audit_maintenance';

// Literal SET LOCAL ROLE statements from a closed whitelist (never string-built; see
// semgrep/prisma-security.yml seer-sql-unsafe-role-concatenation).
const ROLE_STATEMENTS: Readonly<Record<IntegrationRole, string>> = Object.freeze({
  lifecycle_worker: 'SET LOCAL ROLE lifecycle_worker',
  eraser: 'SET LOCAL ROLE eraser',
  audit_maintenance: 'SET LOCAL ROLE audit_maintenance',
});

async function withRole<T>(
  url: string,
  role: IntegrationRole,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(ROLE_STATEMENTS[role]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw error;
  } finally {
    await client.end();
  }
}

async function createUser(options: { deletionDue?: boolean } = {}): Promise<string> {
  const username = `wtest_${randomBytes(6).toString('hex')}`;
  const id = await withOwner(async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO users (username, password_hash, reporting_currency, adult_attested_at, terms_version, privacy_notice_version)
       VALUES ($1, 'integration-test-not-a-real-hash', 'LKR', now(), 'v1', 'v1')
       RETURNING id::text AS id`,
      [username],
    );
    const userId = inserted.rows[0]?.id;
    if (!userId) throw new Error('failed to create fixture user');
    if (options.deletionDue) {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = now() - interval '31 days',
                deletion_effective_at = now() - interval '1 day'
          WHERE id = $1`,
        [userId],
      );
    }
    return userId;
  });
  return id;
}

async function seedFootprint(
  userId: string,
): Promise<{ sessionId: string; deviceId: string }> {
  return withOwner(async (client) => {
    const device = await client.query<{ id: string }>(
      `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
       VALUES ($1, 'Laptop', 'integration-test', $2, now() + interval '90 days')
       RETURNING id::text AS id`,
      [userId, randomBytes(32)],
    );
    const deviceId = device.rows[0]!.id;
    const session = await client.query<{ id: string }>(
      `INSERT INTO sessions (user_id, device_id, token_hash, csrf_token_hash, expires_at, absolute_expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days', now() + interval '30 days')
       RETURNING id::text AS id`,
      [userId, deviceId, randomBytes(32), randomBytes(32)],
    );
    const sessionId = session.rows[0]!.id;
    await client.query(`INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [
      userId,
      randomBytes(32),
    ]);
    await client.query(
      `INSERT INTO transaction_drafts (user_id, payload) VALUES ($1, '{"note":"draft"}'::jsonb)`,
      [userId],
    );
    await client.query(
      `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status)
       VALUES ($1, 'test', 'key-1', $2, 204)`,
      [userId, randomBytes(32)],
    );
    await client.query(
      `INSERT INTO accounts (user_id, name, type, currency)
       VALUES ($1, 'Cash', 'CASH', 'LKR')`,
      [userId],
    );
    await client.query(
      `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
       VALUES ($1, 'USD', 'LKR', CURRENT_DATE, 333.5, 'MANUAL')`,
      [userId],
    );
    await client.query(
      `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
       VALUES ($1, 'auth.signup', 'user', $1, 'SUCCESS', '{}'::jsonb)`,
      [userId],
    );
    return { sessionId, deviceId };
  });
}

interface ErasureJobRow {
  state: string;
  requested_at: Date;
  journal_written_at: Date | null;
  journal_version: string | null;
  erased_at: Date | null;
  journal_acked_at: Date | null;
  attempts: number;
  last_error: string | null;
}

async function getErasureJob(userId: string): Promise<ErasureJobRow | null> {
  return withOwner(async (client) => {
    const result = await client.query<ErasureJobRow>(
      `SELECT state, requested_at, journal_written_at, journal_version, erased_at,
              journal_acked_at, attempts, last_error
         FROM erasure_jobs WHERE user_id = $1`,
      [userId],
    );
    return result.rows[0] ?? null;
  });
}

async function residualCount(userId: string): Promise<number> {
  const tables = [
    'accounts',
    'categories',
    'tags',
    'ledger_accounts',
    'transactions',
    'transaction_drafts',
    'postings',
    'transaction_tags',
    'budgets',
    'idempotency_keys',
    'recovery_codes',
    'trusted_devices',
    'sessions',
    'device_reset_requests',
    'corrections',
    'exchange_rates',
  ];
  return withOwner(async (client) => {
    let total = 0;
    for (const table of tables) {
      const result = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`,
        [userId],
      );
      total += result.rows[0]?.n ?? 0;
    }
    const users = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE id = $1`,
      [userId],
    );
    const audits = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_events
        WHERE actor_id = $1 OR target_id = $1`,
      [userId],
    );
    return total + (users.rows[0]?.n ?? 0) + (audits.rows[0]?.n ?? 0);
  });
}

async function runToJournaled(userId: string): Promise<void> {
  const scan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
  expect(scan.status).toBe('SUCCEEDED');
  expect(scan.processed).toBe(1);
  const journal = await runErasureJournalJob({
    pool,
    journalStore,
    workerId: WORKER_ID,
  });
  expect(journal.status).toBe('SUCCEEDED');
  expect(journal.processed).toBe(1);
  expect((await getErasureJob(userId))?.state).toBe('JOURNALED');
}

async function failureAuditsFor(scope: string): Promise<
  Array<{ action: string; target_type: string; outcome: string; metadata: Record<string, unknown> }>
> {
  return withOwner(async (client) => {
    const result = await client.query<{
      action: string;
      target_type: string;
      outcome: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT action, target_type, outcome, metadata
         FROM audit_events
        WHERE action = 'ops.job.failure' AND metadata->>'scope' = $1
        ORDER BY id`,
      [scope],
    );
    return result.rows;
  });
}

describe('lifecycle jobs integration (PostgreSQL 16, role-separated connections)', () => {
  beforeAll(() => {
    pool = createWorkerPool(workerUrl);
    eraserPool = createEraserPool(eraserUrl);
    auditPool = createAuditMaintenancePool(auditMaintenanceUrl);
  });

  afterAll(async () => {
    await Promise.all([pool.end(), eraserPool.end(), auditPool.end()]);
  });

  beforeEach(async () => {
    journalDir = await mkdtemp(path.join(tmpdir(), 'seer-lifecycle-int-'));
    journalStore = new FilesystemJournalStore({ directory: journalDir });
    await withOwner(async (client) => {
      await client.query(
        `TRUNCATE TABLE users, audit_events, erasure_jobs, job_runs, sign_in_attempt_buckets,
           recovery_code_attempts, auth_rate_limits, privacy_requests, exchange_rates
           RESTART IDENTITY CASCADE`,
      );
    });
  });

  afterEach(async () => {
    await rm(journalDir, { recursive: true, force: true });
  });

  it('runs the full erasure pipeline scan → journal → erase → acknowledge to COMPLETE', async () => {
    const userId = await createUser({ deletionDue: true });
    await seedFootprint(userId);

    const scan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(scan).toMatchObject({ status: 'SUCCEEDED', processed: 1, attempts: 1 });
    const pending = await getErasureJob(userId);
    expect(pending).toMatchObject({
      state: 'JOURNAL_PENDING',
      journal_written_at: null,
      journal_version: null,
      erased_at: null,
      journal_acked_at: null,
      attempts: 0,
      last_error: null,
    });

    const journalResult = await runErasureJournalJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(journalResult).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const journaled = await getErasureJob(userId);
    expect(journaled?.state).toBe('JOURNALED');
    expect(journaled?.journal_written_at).toBeInstanceOf(Date);
    expect(journaled?.journal_version).toMatch(/^v1-[0-9a-f]{32}$/);
    expect(journaled?.erased_at).toBeNull();
    const entry = await journalStore.get(userId);
    expect(entry).toEqual(journalEntryFor(userId, journaled!.requested_at));
    const raw = JSON.parse(
      await readFile(path.join(journalDir, 'erasure', `${userId}.json`), 'utf8'),
    ) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(['erasedAt', 'userId', 'version']);
    expect(raw).toEqual(entry);

    const dbResult = await runErasureDbJob({
      pool,
      eraserPool,
      workerId: WORKER_ID,
    });
    expect(dbResult).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const erased = await getErasureJob(userId);
    expect(erased?.state).toBe('DB_ERASED');
    expect(erased?.erased_at).toBeInstanceOf(Date);
    expect(erased?.journal_acked_at).toBeNull();
    expect(await residualCount(userId)).toBe(0);

    const ackResult = await runErasureAckJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(ackResult).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const complete = await getErasureJob(userId);
    expect(complete?.state).toBe('COMPLETE');
    expect(complete?.journal_acked_at).toBeInstanceOf(Date);
    expect(complete?.journal_written_at).toBeInstanceOf(Date);
    expect(complete?.erased_at).toBeInstanceOf(Date);
    expect(complete?.last_error).toBeNull();

    const runs = await withOwner(async (client) =>
      (
        await client.query<{ job_name: string; status: string; attempts: number }>(
          `SELECT job_name, status, attempts FROM job_runs ORDER BY job_name`,
        )
      ).rows,
    );
    expect(runs).toEqual([
      { job_name: 'deletion-scan', status: 'SUCCEEDED', attempts: 1 },
      { job_name: 'erasure-ack', status: 'SUCCEEDED', attempts: 1 },
      { job_name: 'erasure-db', status: 'SUCCEEDED', attempts: 1 },
      { job_name: 'erasure-journal', status: 'SUCCEEDED', attempts: 1 },
    ]);
    const completionAudits = await withOwner(async (client) =>
      (
        await client.query(
          `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
                  outcome, metadata
             FROM audit_events WHERE action = 'privacy.erasure.complete'`,
        )
      ).rows,
    );
    expect(completionAudits).toEqual([
      {
        actor_id: null,
        action: 'privacy.erasure.complete',
        target_type: 'erasure_job',
        target_id: null,
        outcome: 'SUCCESS',
        metadata: { scope: 'erasure' },
      },
    ]);
  });

  it('scans only due profiles, is idempotent per user, and is race-safe against cancellation', async () => {
    // Not due (still in grace) and a cancelled profile without deletion fields are skipped.
    const inGrace = await createUser();
    await withOwner(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = now() - interval '1 day',
                deletion_effective_at = now() + interval '29 days'
          WHERE id = $1`,
        [inGrace],
      );
    });
    const cancelled = await createUser();
    const due = await createUser({ deletionDue: true });

    const first = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(first).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    expect(await getErasureJob(inGrace)).toBeNull();
    expect(await getErasureJob(cancelled)).toBeNull();
    expect((await getErasureJob(due))?.state).toBe('JOURNAL_PENDING');

    const second = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(second).toMatchObject({ status: 'SUCCEEDED', processed: 0, attempts: 2 });
    expect(await getErasureJob(due)).not.toBeNull();

    // A concurrent lock holder (e.g. an in-flight cancellation or another claim) makes the scan
    // skip the row via SKIP LOCKED without blocking, creating no job.
    const lockedUser = await createUser({ deletionDue: true });
    const locker = new pg.Client({ connectionString: ownerUrl });
    await locker.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [lockedUser]);
      const blocked = await runDeletionScanJob({ pool, workerId: WORKER_ID });
      expect(blocked).toMatchObject({ status: 'SUCCEEDED', processed: 0 });
      expect(await getErasureJob(lockedUser)).toBeNull();
      await locker.query('ROLLBACK');
    } finally {
      await locker.end();
    }
    const afterRelease = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(afterRelease.processed).toBe(1);
    expect((await getErasureJob(lockedUser))?.state).toBe('JOURNAL_PENDING');

    // Once the effective time has passed, cancellation cannot clear the fields (SE004), so a job
    // created by the scan cannot race against a late cancellation.
    const raceUser = await createUser({ deletionDue: true });
    await expect(
      withOwner((client) =>
        client.query(
          `UPDATE users SET deletion_requested_at = NULL, deletion_effective_at = NULL WHERE id = $1`,
          [raceUser],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SE004' });
    const raceScan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(raceScan.processed).toBeGreaterThanOrEqual(1);
    expect((await getErasureJob(raceUser))?.state).toBe('JOURNAL_PENDING');

    // A cancellation that commits during the grace period clears the fields and is never scanned.
    const earlyCancel = await createUser();
    await withOwner(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = now() - interval '1 day',
                deletion_effective_at = now() + interval '29 days'
          WHERE id = $1`,
        [earlyCancel],
      );
      await client.query(
        `UPDATE users SET deletion_requested_at = NULL, deletion_effective_at = NULL WHERE id = $1`,
        [earlyCancel],
      );
    });
    const afterCancel = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(afterCancel.processed).toBe(0);
    expect(await getErasureJob(earlyCancel)).toBeNull();
  });

  it('records journal write failure attempts/last_error, backs off, and accepts an idempotent retry after a lost acknowledgement', async () => {
    const userId = await createUser({ deletionDue: true });
    const scan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(scan.processed).toBe(1);

    const failingStore: JournalStore = {
      put: async () => {
        throw new JournalStoreError('JOURNAL_WRITE_FAILED', 'simulated journal outage');
      },
      get: async () => null,
    };
    const failed = await runErasureJournalJob({
      pool,
      journalStore: failingStore,
      workerId: WORKER_ID,
    });
    expect(failed).toMatchObject({
      status: 'FAILED',
      processed: 0,
      resultCode: 'JOURNAL_WRITE_FAILED',
    });
    const pending = await getErasureJob(userId);
    expect(pending?.state).toBe('JOURNAL_PENDING');
    expect(pending?.attempts).toBe(1);
    expect(pending?.last_error).toContain('JOURNAL_WRITE_FAILED');

    const failedAudits = await failureAuditsFor('erasure-journal');
    expect(failedAudits).toHaveLength(1);
    expect(failedAudits[0]).toEqual({
      action: 'ops.job.failure',
      target_type: 'job_run',
      outcome: 'FAILURE',
      metadata: { scope: 'erasure-journal', result_code: 'JOURNAL_WRITE_FAILED' },
    });
    const failedRun = await withOwner(async (client) =>
      (
        await client.query<{ status: string; last_error: string | null }>(
          `SELECT status, last_error FROM job_runs WHERE job_name = 'erasure-journal'`,
        )
      ).rows[0],
    );
    expect(failedRun?.status).toBe('FAILED');
    expect(failedRun?.last_error).toContain('JOURNAL_WRITE_FAILED');

    // Immediate retry is suppressed by the 60s backoff after attempt 1.
    const backedOff = await runErasureJournalJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(backedOff).toMatchObject({ status: 'SUCCEEDED', processed: 0 });
    const stillPending = await getErasureJob(userId);
    expect(stillPending?.state).toBe('JOURNAL_PENDING');
    expect(stillPending?.attempts).toBe(1);

    // Move the backoff window into the past and fail once more: attempts/last_error grow.
    await withOwner((client) =>
      client.query(
        `UPDATE erasure_jobs SET updated_at = now() - interval '2 minutes' WHERE user_id = $1`,
        [userId],
      ),
    );
    const failingAgain = await runErasureJournalJob({
      pool,
      journalStore: failingStore,
      workerId: WORKER_ID,
    });
    expect(failingAgain.status).toBe('FAILED');
    const pendingTwice = await getErasureJob(userId);
    expect(pendingTwice?.state).toBe('JOURNAL_PENDING');
    expect(pendingTwice?.attempts).toBe(2);
    expect(pendingTwice?.last_error).toContain('JOURNAL_WRITE_FAILED');

    // Rewind the 120s backoff window and retry successfully with the real store.
    await withOwner((client) =>
      client.query(
        `UPDATE erasure_jobs SET updated_at = now() - interval '3 minutes' WHERE user_id = $1`,
        [userId],
      ),
    );
    const recovered = await runErasureJournalJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(recovered).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const journaled = await getErasureJob(userId);
    expect(journaled?.state).toBe('JOURNALED');
    expect(journaled?.last_error).toBeNull();
    expect(journaled?.attempts).toBe(2);

    // Simulate a write that succeeded but whose acknowledgement was lost: the retry presents the
    // same deterministic version and is accepted by the conditional create.
    const retryUser = await createUser({ deletionDue: true });
    const retryScan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(retryScan.processed).toBe(1);
    let wrote = false;
    const lostAckStore: JournalStore = {
      put: async (entry: JournalEntry): Promise<JournalReceipt> => {
        const receipt = await journalStore.put(entry);
        if (!wrote) {
          wrote = true;
          throw new JournalStoreError('JOURNAL_WRITE_FAILED', 'simulated lost acknowledgement');
        }
        return receipt;
      },
      get: (id: string) => journalStore.get(id),
    };
    const lost = await runErasureJournalJob({
      pool,
      journalStore: lostAckStore,
      workerId: WORKER_ID,
    });
    expect(lost.status).toBe('FAILED');
    const retryPending = await getErasureJob(retryUser);
    expect(retryPending?.state).toBe('JOURNAL_PENDING');
    expect(retryPending?.attempts).toBe(1);
    const firstEntry = await journalStore.get(retryUser);
    expect(firstEntry).not.toBeNull();

    await withOwner((client) =>
      client.query(
        `UPDATE erasure_jobs SET updated_at = now() - interval '2 minutes' WHERE user_id = $1`,
        [retryUser],
      ),
    );
    const retried = await runErasureJournalJob({
      pool,
      journalStore: lostAckStore,
      workerId: WORKER_ID,
    });
    expect(retried).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const retryJournaled = await getErasureJob(retryUser);
    expect(retryJournaled?.state).toBe('JOURNALED');
    expect(retryJournaled?.journal_version).toBe(firstEntry?.version);
    expect(await journalStore.get(retryUser)).toEqual(firstEntry);
  });

  it('leaves a job JOURNALED when the eraser connection fails, then erases on retry', async () => {
    const userId = await createUser({ deletionDue: true });
    await seedFootprint(userId);
    await runToJournaled(userId);

    const brokenEraserPool = new pg.Pool({
      connectionString: 'postgresql://seer_eraser:unused@127.0.0.1:1/seer',
      max: 1,
      connectionTimeoutMillis: 500,
    });
    try {
      const failed = await runErasureDbJob({
        pool,
        eraserPool: brokenEraserPool,
        workerId: WORKER_ID,
      });
      expect(failed).toMatchObject({ status: 'FAILED', processed: 0 });
    } finally {
      await brokenEraserPool.end();
    }

    const stillJournaled = await getErasureJob(userId);
    expect(stillJournaled?.state).toBe('JOURNALED');
    expect(stillJournaled?.attempts).toBe(1);
    expect(stillJournaled?.last_error).not.toBeNull();
    expect(await withOwner(async (client) => {
      const result = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM users WHERE id = $1`,
        [userId],
      );
      return result.rows[0]?.n;
    })).toBe(1);
    const failedAudits = await failureAuditsFor('erasure-db');
    expect(failedAudits).toHaveLength(1);
    expect(failedAudits[0]?.metadata).toMatchObject({ scope: 'erasure-db' });

    await withOwner((client) =>
      client.query(
        `UPDATE erasure_jobs SET updated_at = now() - interval '2 minutes' WHERE user_id = $1`,
        [userId],
      ),
    );
    const recovered = await runErasureDbJob({
      pool,
      eraserPool,
      workerId: WORKER_ID,
    });
    expect(recovered).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const erased = await getErasureJob(userId);
    expect(erased?.state).toBe('DB_ERASED');
    expect(erased?.erased_at).toBeInstanceOf(Date);
    expect(await residualCount(userId)).toBe(0);
  });

  it('enforces role discipline: lifecycle_worker cannot erase or modify users, eraser requires JOURNALED and erases', async () => {
    const userId = await createUser({ deletionDue: true });
    await seedFootprint(userId);
    const scan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(scan.processed).toBe(1);

    // lifecycle_worker may lock but not modify user rows (SE003).
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query(
          `UPDATE users SET deletion_requested_at = NULL, deletion_effective_at = NULL WHERE id = $1`,
          [userId],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SE003' });

    // lifecycle_worker has no EXECUTE grant on erase_user_data.
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query('SELECT erase_user_data($1::uuid)', [userId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // eraser cannot erase a JOURNAL_PENDING job (SE135) and cannot update attempts.
    await expect(
      withRole(eraserUrl, 'eraser', (client) =>
        client.query('SELECT erase_user_data($1::uuid)', [userId]),
      ),
    ).rejects.toMatchObject({ code: 'SE135' });
    await expect(
      withRole(eraserUrl, 'eraser', (client) =>
        client.query('UPDATE erasure_jobs SET attempts = 99 WHERE user_id = $1', [userId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // Advance to JOURNALED through the normal journal writer, then eraser can erase.
    const journalResult = await runErasureJournalJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(journalResult.status).toBe('SUCCEEDED');
    const removed = await withRole(eraserUrl, 'eraser', async (client) => {
      const result = await client.query<{ removed: boolean }>(
        'SELECT erase_user_data($1::uuid) AS removed',
        [userId],
      );
      return result.rows[0]?.removed;
    });
    expect(removed).toBe(true);
    expect((await getErasureJob(userId))?.state).toBe('DB_ERASED');
    expect(await residualCount(userId)).toBe(0);

    const ack = await runErasureAckJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(ack).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    expect((await getErasureJob(userId))?.state).toBe('COMPLETE');
  });

  it('leaves a job DB_ERASED on reconciler read-back failure and completes only on verified read-back', async () => {
    const userId = await createUser({ deletionDue: true });
    await seedFootprint(userId);
    await runToJournaled(userId);
    const dbResult = await runErasureDbJob({ pool, eraserPool, workerId: WORKER_ID });
    expect(dbResult).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    expect((await getErasureJob(userId))?.state).toBe('DB_ERASED');

    const missingStore: JournalStore = {
      put: async () => {
        throw new Error('not used');
      },
      get: async () => null,
    };
    const missing = await runErasureAckJob({
      pool,
      journalStore: missingStore,
      workerId: WORKER_ID,
    });
    expect(missing).toMatchObject({ status: 'FAILED', processed: 0, resultCode: 'JOURNAL_MISSING' });
    const afterMissing = await getErasureJob(userId);
    expect(afterMissing?.state).toBe('DB_ERASED');
    expect(afterMissing?.attempts).toBe(1);
    expect(afterMissing?.last_error).toBe('JOURNAL_MISSING');
    expect(afterMissing?.journal_acked_at).toBeNull();
    const ackAudits = await failureAuditsFor('erasure-ack');
    expect(ackAudits).toHaveLength(1);
    expect(ackAudits[0]?.metadata).toEqual({
      scope: 'erasure-ack',
      result_code: 'JOURNAL_MISSING',
    });

    // Backoff rewind, then a version mismatch read-back also leaves DB_ERASED.
    await withOwner((client) =>
      client.query(
        `UPDATE erasure_jobs SET updated_at = now() - interval '2 minutes' WHERE user_id = $1`,
        [userId],
      ),
    );
    const realEntry = await journalStore.get(userId);
    const mismatchedStore: JournalStore = {
      put: async () => {
        throw new Error('not used');
      },
      get: async () => (realEntry ? { ...realEntry, version: 'v1-wrong-version' } : null),
    };
    const mismatched = await runErasureAckJob({
      pool,
      journalStore: mismatchedStore,
      workerId: WORKER_ID,
    });
    expect(mismatched).toMatchObject({
      status: 'FAILED',
      resultCode: 'JOURNAL_VERSION_MISMATCH',
    });
    const afterMismatch = await getErasureJob(userId);
    expect(afterMismatch?.state).toBe('DB_ERASED');
    expect(afterMismatch?.attempts).toBe(2);
    expect(afterMismatch?.last_error).toBe('JOURNAL_VERSION_MISMATCH');

    await withOwner((client) =>
      client.query(
        `UPDATE erasure_jobs SET updated_at = now() - interval '2 minutes' WHERE user_id = $1`,
        [userId],
      ),
    );
    const acked = await runErasureAckJob({
      pool,
      journalStore,
      workerId: WORKER_ID,
    });
    expect(acked).toMatchObject({ status: 'SUCCEEDED', processed: 1 });
    const complete = await getErasureJob(userId);
    expect(complete?.state).toBe('COMPLETE');
    expect(complete?.journal_acked_at).toBeInstanceOf(Date);
    expect(complete?.last_error).toBeNull();
  });

  it('purges expired sessions/devices/resets, attempts/buckets/rate limits, idempotency keys, drafts, privacy requests and old erasure jobs in bounded batches', async () => {
    const userId = await createUser();
    const deviceA = await seedFootprint(userId);
    // Use owner seeded device ids under userId for reset request foreign keys.
    const extraDevice = await withOwner(async (client) => {
      const result = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Phone', 'integration-test', $2, now() + interval '10 days')
         RETURNING id::text AS id`,
        [userId, randomBytes(32)],
      );
      return result.rows[0]!.id;
    });
    expect(deviceA.deviceId).toBeTruthy();

    const seeded = await withOwner(async (client) => {
      // Sessions: old revoked (delete), recent revoked (keep), active (keep).
      await client.query(
        `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at, expires_at, absolute_expires_at, revoked_at)
         VALUES
           ($1, $2, $3, now() - interval '40 days', now() - interval '33 days', now() - interval '1 day', now() - interval '31 days'),
           ($1, $4, $5, now() - interval '10 days', now() - interval '3 days', now() + interval '20 days', now() - interval '1 day'),
           ($1, $6, $7, now(), now() + interval '7 days', now() + interval '30 days', NULL)`,
        [
          userId,
          randomBytes(32),
          randomBytes(32),
          randomBytes(32),
          randomBytes(32),
          randomBytes(32),
          randomBytes(32),
        ],
      );
      // Devices: old revoked (delete), recent revoked (keep), active (keep).
      await client.query(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, created_at, expires_at, revoked_at)
         VALUES
           ($1, 'Old', 'test', $2, now() - interval '100 days', now() - interval '10 days', now() - interval '31 days'),
           ($1, 'Recent', 'test', $3, now() - interval '10 days', now() + interval '80 days', now() - interval '1 day'),
           ($1, 'Active', 'test', $4, now(), now() + interval '90 days', NULL)`,
        [userId, randomBytes(32), randomBytes(32), randomBytes(32)],
      );
      // Device reset requests: old completed (delete), recent cancelled (keep). Closed historical
      // rows cannot be created through the PENDING-first guard without waiting weeks, so the
      // fixture seeds these two rows with session_replication_role = replica in a scoped tx.
      await client.query(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Reset', 'test', $2, now() + interval '90 days')`,
        [userId, randomBytes(32)],
      );
      // Sync extraDevice pending request must be unique; create pending future for a second user.
      const user2 = await createUser();
      const device2 = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Pending', 'test', $2, now() + interval '90 days') RETURNING id::text AS id`,
        [user2, randomBytes(32)],
      );
      await client.query(
        `INSERT INTO device_reset_requests (user_id, device_id, status, created_at, effective_at, expires_at)
         VALUES ($1, $2, 'PENDING', now() - interval '1 day',
                 now() - interval '1 day' + interval '48 hours',
                 now() - interval '1 day' + interval '48 hours' + interval '7 days')`,
        [user2, device2.rows[0]!.id],
      );

      // Attempts / buckets / rate limits.
      await client.query(
        `INSERT INTO recovery_code_attempts (username_hash, address_hash, attempted_at)
         VALUES ($1, $2, now() - interval '31 days'), ($3, $4, now() - interval '29 days')`,
        [randomBytes(16), randomBytes(16), randomBytes(16), randomBytes(16)],
      );
      await client.query(
        `INSERT INTO sign_in_attempt_buckets (username_hash, address_hash, failed_logins, last_failed_at)
         VALUES ($1, $2, 3, now() - interval '31 minutes'), ($3, $4, 3, now() - interval '29 minutes')`,
        [randomBytes(16), randomBytes(16), randomBytes(16), randomBytes(16)],
      );
      await client.query(
        `INSERT INTO auth_rate_limits (scope, key_hash, window_start, count)
         VALUES ('test', $1, now() - interval '31 days', 1), ('test', $2, now() - interval '29 days', 1)`,
        [randomBytes(16), randomBytes(16)],
      );

      // Idempotency keys (7 days), drafts (90 days idle), privacy requests (12 months).
      await client.query(
        `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status, created_at, expires_at)
         VALUES
           ($1, 'test', 'old-idem', $2, 204, now() - interval '8 days', now() - interval '8 days' + interval '7 days'),
           ($1, 'test', 'recent-idem', $3, 204, now() - interval '2 days', now() - interval '2 days' + interval '7 days')`,
        [userId, randomBytes(32), randomBytes(32)],
      );
      await client.query(
        `INSERT INTO transaction_drafts (user_id, payload, updated_at)
         VALUES ($1, '{"n":1}'::jsonb, now() - interval '91 days'),
                ($1, '{"n":2}'::jsonb, now() - interval '89 days')`,
        [userId],
      );
      const privacyOld = await client.query<{ id: string }>(
        `INSERT INTO privacy_requests (contact, message, created_at, expires_at)
         VALUES ('contact-old', 'old message', now() - interval '13 months',
                 now() - interval '13 months' + interval '12 months')
         RETURNING id::text AS id`,
      );
      const privacyRecent = await client.query<{ id: string }>(
        `INSERT INTO privacy_requests (contact, message, created_at, expires_at)
         VALUES ('contact-recent', 'recent message', now() - interval '1 day',
                 now() - interval '1 day' + interval '12 months')
         RETURNING id::text AS id`,
      );

      // Erasure jobs: old COMPLETE (delete), recent COMPLETE (keep), old JOURNALED (keep).
      const makeCompleteJob = async (userIdForJob: string, ackedDaysAgo: number) => {
        await client.query(
          `INSERT INTO erasure_jobs (user_id, state, requested_at)
           VALUES ($1, 'JOURNAL_PENDING', now() - interval '40 days')`,
          [userIdForJob],
        );
        await client.query(
          `UPDATE erasure_jobs SET state = 'JOURNALED', journal_written_at = now() - interval '40 days',
                  journal_version = 'v1-test', updated_at = now() - interval '40 days'
            WHERE user_id = $1`,
          [userIdForJob],
        );
        await client.query(
          `UPDATE erasure_jobs SET state = 'DB_ERASED', erased_at = now() - interval '40 days'
            WHERE user_id = $1`,
          [userIdForJob],
        );
        await client.query(
          `UPDATE erasure_jobs SET state = 'COMPLETE', journal_acked_at = now() - make_interval(days => $2),
                  updated_at = now() - make_interval(days => $2)
            WHERE user_id = $1`,
          [userIdForJob, ackedDaysAgo],
        );
      };
      const oldCompleteUser = randomUUID();
      const recentCompleteUser = randomUUID();
      const oldJournaledUser = randomUUID();
      await makeCompleteJob(oldCompleteUser, 36);
      await makeCompleteJob(recentCompleteUser, 34);
      await client.query(
        `INSERT INTO erasure_jobs (user_id, state, requested_at, updated_at)
         VALUES ($1, 'JOURNAL_PENDING', now() - interval '40 days', now() - interval '40 days')`,
        [oldJournaledUser],
      );
      await client.query(
        `UPDATE erasure_jobs SET state = 'JOURNALED', journal_written_at = now() - interval '40 days',
                journal_version = 'v1-test', updated_at = now() - interval '40 days'
          WHERE user_id = $1`,
        [oldJournaledUser],
      );

      return {
        oldResetId: '',
        privacyOldId: privacyOld.rows[0]!.id,
        privacyRecentId: privacyRecent.rows[0]!.id,
        oldCompleteUser,
        recentCompleteUser,
        oldJournaledUser,
      };
    });

    const replicaSeeded = await withOwner(async (client) => {
      await client.query('ALTER TABLE device_reset_requests DISABLE TRIGGER guard_device_reset');
      try {
        const oldReset = await client.query<{ id: string }>(
          `INSERT INTO device_reset_requests (user_id, device_id, status, created_at, effective_at, expires_at, completed_at)
           VALUES ($1, $2, 'COMPLETED', now() - interval '45 days',
                   now() - interval '45 days' + interval '48 hours',
                   now() - interval '45 days' + interval '48 hours' + interval '7 days',
                   now() - interval '35 days')
           RETURNING id::text AS id`,
          [userId, extraDevice],
        );
        await client.query(
          `INSERT INTO device_reset_requests (user_id, device_id, status, created_at, effective_at, expires_at, cancelled_at, cancel_reason)
           VALUES ($1, $2, 'CANCELLED', now() - interval '10 days',
                   now() - interval '10 days' + interval '48 hours',
                   now() - interval '10 days' + interval '48 hours' + interval '7 days',
                   now() - interval '2 days', 'PASSWORD_SIGNIN')`,
          [userId, extraDevice],
        );
        return { oldResetId: oldReset.rows[0]!.id };
      } finally {
        await client.query('ALTER TABLE device_reset_requests ENABLE TRIGGER guard_device_reset');
      }
    });
    seeded.oldResetId = replicaSeeded.oldResetId;

    // Guards: lifecycle_worker may not delete a non-expired privacy request (SE133) or a job that
    // is not an old COMPLETE job (SE131).
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query('DELETE FROM privacy_requests WHERE id = $1', [seeded.privacyRecentId]),
      ),
    ).rejects.toMatchObject({ code: 'SE133' });
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query('DELETE FROM erasure_jobs WHERE user_id = $1', [seeded.recentCompleteUser]),
      ),
    ).rejects.toMatchObject({ code: 'SE131' });
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query('DELETE FROM erasure_jobs WHERE user_id = $1', [seeded.oldJournaledUser]),
      ),
    ).rejects.toMatchObject({ code: 'SE131' });

    const purge = await runRetentionPurgeJob({ pool, workerId: WORKER_ID });
    expect(purge).toMatchObject({ status: 'SUCCEEDED', processed: 10 });

    const remaining = await withOwner(async (client) => {
      const sessions = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM sessions WHERE user_id = $1`,
        [userId],
      );
      const devices = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM trusted_devices WHERE user_id = $1`,
        [userId],
      );
      const resets = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM device_reset_requests WHERE user_id = $1`,
        [userId],
      );
      const attempts = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM recovery_code_attempts`,
      );
      const buckets = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM sign_in_attempt_buckets`,
      );
      const limits = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM auth_rate_limits`,
      );
      const idem = await client.query<{ key: string }>(
        `SELECT key FROM idempotency_keys WHERE user_id = $1 ORDER BY key`,
        [userId],
      );
      const drafts = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM transaction_drafts WHERE user_id = $1`,
        [userId],
      );
      const privacy = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM privacy_requests ORDER BY created_at`,
      );
      const jobs = await client.query<{ user_id: string }>(
        `SELECT user_id::text AS user_id FROM erasure_jobs ORDER BY user_id`,
      );
      return {
        sessions: sessions.rows[0]?.n,
        devices: devices.rows[0]?.n,
        resets: resets.rows[0]?.n,
        attempts: attempts.rows[0]?.n,
        buckets: buckets.rows[0]?.n,
        limits: limits.rows[0]?.n,
        idem: idem.rows.map((row) => row.key),
        drafts: drafts.rows[0]?.n,
        privacy: privacy.rows.map((row) => row.id),
        jobs: jobs.rows.map((row) => row.user_id),
      };
    });

    // userId keeps: 2 recent revoked/active + 1 footprint active session = 3 sessions;
    // 5 devices (footprint Laptop, Phone, Reset, Recent, Active); 1 recent cancelled reset;
    // 1 recent attempt/bucket/limit each; key-1 + recent-idem; 2 drafts; 1 privacy request.
    expect(remaining.sessions).toBe(3);
    expect(remaining.devices).toBe(5);
    expect(remaining.resets).toBe(1);
    expect(remaining.attempts).toBe(1);
    expect(remaining.buckets).toBe(1);
    expect(remaining.limits).toBe(1);
    expect(remaining.idem).toEqual(['key-1', 'recent-idem']);
    expect(remaining.drafts).toBe(2);
    expect(remaining.privacy).toEqual([seeded.privacyRecentId]);
    expect(remaining.jobs).toContain(seeded.recentCompleteUser);
    expect(remaining.jobs).toContain(seeded.oldJournaledUser);
    expect(remaining.jobs).not.toContain(seeded.oldCompleteUser);

    const runs = await withOwner(async (client) =>
      (
        await client.query<{ job_name: string; status: string }>(
          `SELECT job_name, status FROM job_runs WHERE job_name = 'retention-purge'`,
        )
      ).rows,
    );
    expect(runs).toEqual([{ job_name: 'retention-purge', status: 'SUCCEEDED' }]);
  });

  it('purges audit events older than 12 months as audit_maintenance only and records job_runs/heartbeat', async () => {
    const seeded = await withOwner(async (client) => {
      const oldRow = await client.query<{ id: string }>(
        `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata, occurred_at)
         VALUES (NULL, 'auth.signup', 'user', $1, 'SUCCESS', '{}'::jsonb, now() - interval '13 months')
         RETURNING id::text AS id`,
        [randomUUID()],
      );
      const recentRow = await client.query<{ id: string }>(
        `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata, occurred_at)
         VALUES (NULL, 'auth.signup', 'user', $1, 'SUCCESS', '{}'::jsonb, now() - interval '1 month')
         RETURNING id::text AS id`,
        [randomUUID()],
      );
      return { oldId: oldRow.rows[0]!.id, recentId: recentRow.rows[0]!.id };
    });

    // lifecycle_worker cannot delete audit rows (no grant), and audit_maintenance cannot delete
    // recent rows (SE122).
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query('DELETE FROM audit_events WHERE id = $1', [seeded.oldId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withRole(auditMaintenanceUrl, 'audit_maintenance', (client) =>
        client.query('DELETE FROM audit_events WHERE id = $1', [seeded.recentId]),
      ),
    ).rejects.toMatchObject({ code: 'SE122' });

    const first = await runAuditRetentionJob({
      lifecyclePool: pool,
      auditPool,
      workerId: WORKER_ID,
    });
    expect(first).toMatchObject({ status: 'SUCCEEDED', processed: 1, attempts: 1 });
    const remaining = await withOwner(async (client) =>
      (
        await client.query<{ id: string }>(
          `SELECT id::text AS id FROM audit_events WHERE id IN ($1, $2) ORDER BY id`,
          [seeded.oldId, seeded.recentId],
        )
      ).rows.map((row) => row.id),
    );
    expect(remaining).toEqual([seeded.recentId]);

    const run = await withOwner(async (client) =>
      (
        await client.query<{ status: string; finished_at: Date | null; heartbeat_at: Date }>(
          `SELECT status, finished_at, heartbeat_at FROM job_runs WHERE job_name = 'audit-retention'`,
        )
      ).rows[0],
    );
    expect(run?.status).toBe('SUCCEEDED');
    expect(run?.finished_at).toBeInstanceOf(Date);
    expect(run?.heartbeat_at).toBeInstanceOf(Date);

    const second = await runAuditRetentionJob({
      lifecyclePool: pool,
      auditPool,
      workerId: WORKER_ID,
    });
    expect(second).toMatchObject({ status: 'SUCCEEDED', processed: 0, attempts: 2 });
  });

  it('expires idle/absolute sessions, stale devices and past-expiry PENDING device resets with audits', async () => {
    const userId = await createUser();
    const user2 = await createUser();
    const seeded = await withOwner(async (client) => {
      const expiredDevice = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, created_at, expires_at)
         VALUES ($1, 'Expired', 'test', $2, now() - interval '100 days', now() - interval '1 hour')
         RETURNING id::text AS id`,
        [userId, randomBytes(32)],
      );
      const activeDevice = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'Active', 'test', $2, now() + interval '30 days')
         RETURNING id::text AS id`,
        [userId, randomBytes(32)],
      );
      const idleSession = await client.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at, expires_at, absolute_expires_at, last_seen_at)
         VALUES ($1, $2, $3, now() - interval '10 days', now() - interval '1 hour', now() + interval '20 days', now() - interval '8 days')
         RETURNING id::text AS id`,
        [userId, randomBytes(32), randomBytes(32)],
      );
      const absoluteSession = await client.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at, expires_at, absolute_expires_at)
         VALUES ($1, $2, $3, now() - interval '31 days', now() - interval '1 day', now() - interval '1 hour')
         RETURNING id::text AS id`,
        [userId, randomBytes(32), randomBytes(32)],
      );
      const activeSession = await client.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, expires_at, absolute_expires_at)
         VALUES ($1, $2, $3, now() + interval '7 days', now() + interval '30 days')
         RETURNING id::text AS id`,
        [userId, randomBytes(32), randomBytes(32)],
      );
      const expiredReset = await client.query<{ id: string }>(
        `INSERT INTO device_reset_requests (user_id, device_id, status, created_at, effective_at, expires_at)
         VALUES ($1, $2, 'PENDING', now() - interval '10 days',
                 now() - interval '10 days' + interval '48 hours',
                 now() - interval '10 days' + interval '48 hours' + interval '7 days')
         RETURNING id::text AS id`,
        [userId, activeDevice.rows[0]!.id],
      );
      const futureDevice = await client.query<{ id: string }>(
        `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
         VALUES ($1, 'FutureReset', 'test', $2, now() + interval '90 days')
         RETURNING id::text AS id`,
        [user2, randomBytes(32)],
      );
      const futureReset = await client.query<{ id: string }>(
        `INSERT INTO device_reset_requests (user_id, device_id, status, created_at, effective_at, expires_at)
         VALUES ($1, $2, 'PENDING', now() - interval '1 hour',
                 now() - interval '1 hour' + interval '48 hours',
                 now() - interval '1 hour' + interval '48 hours' + interval '7 days')
         RETURNING id::text AS id`,
        [user2, futureDevice.rows[0]!.id],
      );
      return {
        expiredDeviceId: expiredDevice.rows[0]!.id,
        activeDeviceId: activeDevice.rows[0]!.id,
        idleSessionId: idleSession.rows[0]!.id,
        absoluteSessionId: absoluteSession.rows[0]!.id,
        activeSessionId: activeSession.rows[0]!.id,
        expiredResetId: expiredReset.rows[0]!.id,
        futureResetId: futureReset.rows[0]!.id,
      };
    });

    // Guard SE117: a PENDING reset cannot be expired before expires_at.
    await expect(
      withRole(workerUrl, 'lifecycle_worker', (client) =>
        client.query(
          `UPDATE device_reset_requests SET status = 'EXPIRED' WHERE id = $1`,
          [seeded.futureResetId],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SE117' });

    const sweep = await runExpirySweepJob({ pool, workerId: WORKER_ID });
    expect(sweep).toMatchObject({ status: 'SUCCEEDED', processed: 4 });

    const state = await withOwner(async (client) => {
      const sessions = await client.query<{ id: string; revoked_at: Date | null }>(
        `SELECT id::text AS id, revoked_at FROM sessions ORDER BY id`,
      );
      const devices = await client.query<{ id: string; revoked_at: Date | null }>(
        `SELECT id::text AS id, revoked_at FROM trusted_devices ORDER BY id`,
      );
      const resets = await client.query<{
        id: string;
        status: string;
        completed_at: Date | null;
        cancelled_at: Date | null;
        cancelled_by_session_id: string | null;
        cancel_reason: string | null;
      }>(
        `SELECT id::text AS id, status, completed_at, cancelled_at,
                cancelled_by_session_id::text AS cancelled_by_session_id, cancel_reason
           FROM device_reset_requests ORDER BY id`,
      );
      return { sessions: sessions.rows, devices: devices.rows, resets: resets.rows };
    });
    const sessionById = new Map(state.sessions.map((row) => [row.id, row]));
    expect(sessionById.get(seeded.idleSessionId)?.revoked_at).toBeInstanceOf(Date);
    expect(sessionById.get(seeded.absoluteSessionId)?.revoked_at).toBeInstanceOf(Date);
    expect(sessionById.get(seeded.activeSessionId)?.revoked_at).toBeNull();
    const deviceById = new Map(state.devices.map((row) => [row.id, row]));
    expect(deviceById.get(seeded.expiredDeviceId)?.revoked_at).toBeInstanceOf(Date);
    expect(deviceById.get(seeded.activeDeviceId)?.revoked_at).toBeNull();
    const resetById = new Map(state.resets.map((row) => [row.id, row]));
    expect(resetById.get(seeded.expiredResetId)).toMatchObject({
      status: 'EXPIRED',
      completed_at: null,
      cancelled_at: null,
      cancelled_by_session_id: null,
      cancel_reason: null,
    });
    expect(resetById.get(seeded.futureResetId)?.status).toBe('PENDING');

    const audits = await withOwner(async (client) =>
      (
        await client.query<{ action: string; target_type: string; actor_id: string | null; metadata: Record<string, unknown> }>(
          `SELECT action, target_type, actor_id::text AS actor_id, metadata
             FROM audit_events
            WHERE action IN ('auth.session.expire', 'auth.trusted_device.revoke', 'auth.device_reset.expire')
            ORDER BY action`,
        )
      ).rows,
    );
    expect(audits.map((row) => [row.action, row.target_type, row.metadata])).toEqual([
      ['auth.device_reset.expire', 'device_reset_request', { scope: 'device_reset' }],
      ['auth.session.expire', 'session', { scope: 'session' }],
      ['auth.session.expire', 'session', { scope: 'session' }],
      ['auth.trusted_device.revoke', 'trusted_device', { scope: 'device_expiry' }],
    ]);
    expect(audits.every((row) => row.actor_id === null)).toBe(true);

    const second = await runExpirySweepJob({ pool, workerId: WORKER_ID });
    expect(second).toMatchObject({ status: 'SUCCEEDED', processed: 0, attempts: 2 });
  });

  it('skips when the singleton advisory lock is held and marks stale RUNNING runs FAILED', async () => {
    const locker = await withRole(workerUrl, 'lifecycle_worker', async (client) => {
      const result = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        ['seer:job:deletion-scan'],
      );
      return result.rows[0]?.acquired;
    });
    expect(locker).toBe(true);

    // Re-acquire and hold the lock on an open transaction while the scan tries to run.
    const holder = new pg.Client({ connectionString: workerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SET LOCAL ROLE lifecycle_worker');
      const acquired = await holder.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        ['seer:job:deletion-scan'],
      );
      expect(acquired.rows[0]?.acquired).toBe(true);
      const skipped = await runDeletionScanJob({ pool, workerId: WORKER_ID });
      expect(skipped).toMatchObject({
        started: false,
        status: 'SKIPPED_LOCK',
        processed: 0,
        attempts: 0,
      });
      const runCount = await withOwner(async (client) =>
        (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM job_runs`)).rows[0]?.n,
      );
      expect(runCount).toBe(0);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }

    await withOwner((client) =>
      client.query(
        `INSERT INTO job_runs (job_name, run_key, worker_id, status, attempts, started_at, heartbeat_at, finished_at, last_error)
         VALUES ('deletion-scan', 'deletion-scan:2020-01-01T00:00Z', 'old-worker', 'RUNNING', 1,
                 now() - interval '2 hours', now() - interval '20 minutes', NULL, NULL)`,
      ),
    );
    const scan = await runDeletionScanJob({ pool, workerId: WORKER_ID });
    expect(scan).toMatchObject({ status: 'SUCCEEDED', processed: 0, attempts: 1 });

    const stale = await withOwner(async (client) =>
      (
        await client.query<{ status: string; finished_at: Date | null; last_error: string | null }>(
          `SELECT status, finished_at, last_error FROM job_runs
            WHERE job_name = 'deletion-scan' AND run_key = 'deletion-scan:2020-01-01T00:00Z'`,
        )
      ).rows[0],
    );
    expect(stale?.status).toBe('FAILED');
    expect(stale?.finished_at).toBeInstanceOf(Date);
    expect(stale?.last_error).toBe('STALE_HEARTBEAT');
    const audits = await failureAuditsFor('deletion-scan');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toEqual({
      scope: 'deletion-scan',
      result_code: 'STALE_HEARTBEAT',
    });
  });
});
