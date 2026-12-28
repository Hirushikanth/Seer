// Local logical restore drill (M6; architecture section 8.3).
//
// This proves the LOCAL LOGICAL-RESTORE path only:
//   1. starts a disposable PostgreSQL 16 source container, applies migrations and provisions the
//      five runtime login roles;
//   2. seeds test users including one fully erased profile (COMPLETE erasure job + journal object),
//      one mid-pipeline profile (JOURNALED job + journal, user still present), one resurrected
//      profile present in the database with a journal entry but no erasure job (simulating a
//      backup taken before erasure), and an untouched control user;
//   3. pg_dump --format=plain the source database;
//   4. starts a FRESH isolated disposable PostgreSQL 16 target container, provisions roles and
//      restores the plain dump into a new database;
//   5. re-applies every journal entry per architecture section 8.3: user absent + job COMPLETE is
//      recorded; a present (resurrected) user gets a job recreated through JOURNAL_PENDING ->
//      JOURNALED using the existing journal version, is erased by erase_user_data under the
//      eraser role, and is acknowledged by the reconciler (read-back verified);
//   6. verifies zero residual rows (user, sessions/credentials, devices, ledger, drafts, audit
//      identity) for every journaled user;
//   7. writes ops.backup.restore and prints journal count, re-erased count, zero-residual verdict
//      and elapsed time.
//
// PITR, daily backup retention and the WORM Object Lock bucket are hosting/M7 concerns and are
// NOT proven by this local drill.
//
// Usage: npm run drill:restore --workspace apps/worker   (or npx tsx this-file)

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createEraserPool, createWorkerPool } from '../../src/db/worker-pool.js';
import { runErasureAckJob } from '../../src/lifecycle/erasure-ack.job.js';
import { runErasureDbJob } from '../../src/lifecycle/erasure-db.job.js';
import { runErasureJournalJob } from '../../src/lifecycle/erasure-journal.job.js';
import { runDeletionScanJob } from '../../src/lifecycle/deletion-scan.job.js';
import {
  FilesystemJournalStore,
  journalEntryFor,
  type JournalEntry,
} from '../../src/lifecycle/journal-store.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

function findDocker(): string {
  if (process.env['DOCKER_BIN']) return process.env['DOCKER_BIN'];
  const candidates = [
    'docker',
    path.join(process.env['HOME'] ?? '', '.docker/bin/docker'),
    '/Applications/Docker.app/Contents/Resources/bin/docker',
    '/usr/local/bin/docker',
  ];
  for (const candidate of candidates) {
    if (candidate === 'docker') continue;
    if (existsSync(candidate)) return candidate;
  }
  return 'docker';
}

const DOCKER = findDocker();

function run(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: Buffer | string } = {},
): SpawnSyncReturns<Buffer> {
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    input: options.input,
    maxBuffer: 256 * 1024 * 1024,
  });
}

function runChecked(
  label: string,
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: Buffer | string } = {},
): SpawnSyncReturns<Buffer> {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const stderr = result.stderr?.toString('utf8').trim() ?? '';
    const stdout = result.stdout?.toString('utf8').trim() ?? '';
    throw new Error(
      `${label} failed (exit ${String(result.status)}): ${stderr || stdout || 'no output'}`,
    );
  }
  return result;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('failed to allocate a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function startContainer(name: string, port: number, password: string): Promise<void> {
  const created = run(DOCKER, [
    'run',
    '-d',
    '--name',
    name,
    '--label',
    'seer.test-harness=worker-restore-drill',
    '-e',
    'POSTGRES_USER=postgres',
    '-e',
    `POSTGRES_PASSWORD=${password}`,
    '-e',
    'POSTGRES_DB=seer_worker_test',
    '--health-cmd',
    'pg_isready -h 127.0.0.1 -U postgres -d seer_worker_test',
    '--health-interval',
    '1s',
    '--health-timeout',
    '3s',
    '--health-retries',
    '60',
    '-p',
    `127.0.0.1:${port}:5432`,
    'postgres:16',
  ]);
  if (created.status !== 0) {
    throw new Error(
      `failed to start container ${name}: ${created.stderr?.toString('utf8') ?? ''}`,
    );
  }
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const health = run(DOCKER, [
      'inspect',
      '--format',
      '{{.State.Health.Status}}',
      name,
    ]);
    const status = health.stdout?.toString('utf8').trim();
    if (status === 'healthy') return;
    if (status === 'unhealthy') {
      const logs = run(DOCKER, ['logs', name]);
      throw new Error(
        `container ${name} became unhealthy: ${logs.stderr?.toString('utf8') ?? ''}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`container ${name} did not become healthy`);
}

function removeContainer(name: string): void {
  run(DOCKER, ['rm', '-f', name]);
}

function ownerUrlFor(port: number, password: string, database = 'seer_worker_test'): string {
  return `postgres://postgres:${password}@127.0.0.1:${port}/${database}`;
}

function roleUrl(ownerUrl: string, login: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = login;
  url.password = password;
  return url.toString();
}

function applyMigrations(ownerUrl: string): void {
  runChecked('prisma migrate deploy', 'npm', ['run', '--silent', 'db:migrate'], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: ownerUrl },
  });
}

interface Passwords {
  readonly appUser: string;
  readonly appAuth: string;
  readonly lifecycleWorker: string;
  readonly eraser: string;
  readonly auditMaintenance: string;
}

function generatePasswords(): Passwords {
  return {
    appUser: randomBytes(24).toString('base64url'),
    appAuth: randomBytes(24).toString('base64url'),
    lifecycleWorker: randomBytes(24).toString('base64url'),
    eraser: randomBytes(24).toString('base64url'),
    auditMaintenance: randomBytes(24).toString('base64url'),
  };
}

function provisionRoles(ownerUrl: string, passwords: Passwords): void {
  runChecked('provision login roles', process.execPath, ['db/scripts/provision-login-roles.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      OWNER_DATABASE_URL: ownerUrl,
      SEER_APP_USER_PASSWORD: passwords.appUser,
      SEER_APP_AUTH_PASSWORD: passwords.appAuth,
      SEER_LIFECYCLE_WORKER_PASSWORD: passwords.lifecycleWorker,
      SEER_ERASER_PASSWORD: passwords.eraser,
      SEER_AUDIT_MAINTENANCE_PASSWORD: passwords.auditMaintenance,
    },
  });
}

function dockerPsql(
  container: string,
  password: string,
  database: string,
  args: readonly string[],
  input?: Buffer | string,
): SpawnSyncReturns<Buffer> {
  return runChecked(
    `psql ${container}/${database}`,
    DOCKER,
    [
      'exec',
      '-i',
      '-e',
      `PGPASSWORD=${password}`,
      container,
      'psql',
      '-h',
      '127.0.0.1',
      '-U',
      'postgres',
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
      ...args,
    ],
    input === undefined ? {} : { input },
  );
}

async function createSeedUser(
  client: pg.Client,
  username: string,
  deletionDue: boolean,
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO users (username, password_hash, reporting_currency, adult_attested_at, terms_version, privacy_notice_version)
     VALUES ($1, 'restore-drill-not-a-real-hash', 'LKR', now(), 'v1', 'v1')
     RETURNING id::text AS id`,
    [username],
  );
  const userId = inserted.rows[0]!.id;
  if (deletionDue) {
    await client.query(
      `UPDATE users
          SET deletion_requested_at = now() - interval '31 days',
              deletion_effective_at = now() - interval '1 day'
        WHERE id = $1`,
      [userId],
    );
  }
  const device = await client.query<{ id: string }>(
    `INSERT INTO trusted_devices (user_id, name, platform, token_hash, expires_at)
     VALUES ($1, 'Drill device', 'restore-drill', $2, now() + interval '90 days')
     RETURNING id::text AS id`,
    [userId, randomBytes(32)],
  );
  await client.query(
    `INSERT INTO sessions (user_id, device_id, token_hash, csrf_token_hash, expires_at, absolute_expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '7 days', now() + interval '30 days')`,
    [userId, device.rows[0]!.id, randomBytes(32), randomBytes(32)],
  );
  await client.query('INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)', [
    userId,
    randomBytes(32),
  ]);
  await client.query(
    `INSERT INTO transaction_drafts (user_id, payload) VALUES ($1, '{"note":"drill draft"}'::jsonb)`,
    [userId],
  );
  await client.query(
    `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status)
     VALUES ($1, 'drill', 'drill-key', $2, 204)`,
    [userId, randomBytes(32)],
  );
  await client.query(
    `INSERT INTO accounts (user_id, name, type, currency) VALUES ($1, 'Drill Cash', 'CASH', 'LKR')`,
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
  return userId;
}

const USER_TABLES = [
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
] as const;

async function residualRowsFor(client: pg.Client, userId: string): Promise<number> {
  let total = 0;
  for (const table of USER_TABLES) {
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
    `SELECT count(*)::int AS n FROM audit_events WHERE actor_id = $1 OR target_id = $1`,
    [userId],
  );
  return total + (users.rows[0]?.n ?? 0) + (audits.rows[0]?.n ?? 0);
}

interface JournalSummary {
  readonly journalEntries: number;
  readonly alreadyComplete: number;
  readonly reErased: number;
  readonly zeroResidual: boolean;
  readonly residualRows: number;
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const tempDir = await mkdtemp(path.join(tmpdir(), 'seer-restore-drill-'));
  const journalDir = path.join(tempDir, 'journal');
  const journalStore = new FilesystemJournalStore({ directory: journalDir });
  const sourceContainer = `seer-drill-src-${process.pid}-${Date.now()}`;
  const targetContainer = `seer-drill-dst-${process.pid}-${Date.now()}`;
  const sourcePassword = randomBytes(24).toString('base64url');
  const targetPassword = randomBytes(24).toString('base64url');
  const sourcePasswords = generatePasswords();
  const targetPasswords = generatePasswords();
  const pools: pg.Pool[] = [];
  const clients: pg.Client[] = [];

  const stageMs: { dump?: number; restore?: number; reconcile?: number } = {};
  try {
    log('== Restore drill: starting disposable source and target PostgreSQL 16 containers ==');
    const [sourcePort, targetPort] = await Promise.all([freePort(), freePort()]);
    await startContainer(sourceContainer, sourcePort, sourcePassword);
    const sourceOwnerUrl = ownerUrlFor(sourcePort, sourcePassword);
    const sourceWorkerUrl = roleUrl(
      sourceOwnerUrl,
      'seer_lifecycle_worker',
      sourcePasswords.lifecycleWorker,
    );
    const sourceEraserUrl = roleUrl(sourceOwnerUrl, 'seer_eraser', sourcePasswords.eraser);
    applyMigrations(sourceOwnerUrl);
    provisionRoles(sourceOwnerUrl, sourcePasswords);

    // ---- Seed the source instance -------------------------------------------------------
    log('== Seeding source instance (fully erased, mid-pipeline, resurrected and control users) ==');
    const sourceOwner = new pg.Client({ connectionString: sourceOwnerUrl });
    await sourceOwner.connect();
    clients.push(sourceOwner);
    const sourcePool = createWorkerPool(sourceWorkerUrl);
    const sourceEraserPool = createEraserPool(sourceEraserUrl);
    pools.push(sourcePool, sourceEraserPool);
    const workerId = 'restore-drill-source';

    const erasedUser = await createSeedUser(sourceOwner, 'drill_erased', true);
    const scanA = await runDeletionScanJob({ pool: sourcePool, workerId });
    const journalA = await runErasureJournalJob({
      pool: sourcePool,
      journalStore,
      workerId,
    });
    const eraseA = await runErasureDbJob({
      pool: sourcePool,
      eraserPool: sourceEraserPool,
      workerId,
    });
    const ackA = await runErasureAckJob({ pool: sourcePool, journalStore, workerId });
    if (
      scanA.status !== 'SUCCEEDED' ||
      journalA.status !== 'SUCCEEDED' ||
      eraseA.status !== 'SUCCEEDED' ||
      ackA.status !== 'SUCCEEDED'
    ) {
      throw new Error('failed to seed the fully erased profile');
    }

    // Resurrected profile: present in the database (no deletion fields yet, as in a backup taken
    // before the deletion request), but the journal already holds an entry for it.
    const resurrectedUser = await createSeedUser(sourceOwner, 'drill_resurrected', false);
    const resurrectedTime = new Date(Date.now() - 3_600_000);
    const resurrectedEntry = journalEntryFor(resurrectedUser, resurrectedTime);
    await journalStore.put(resurrectedEntry);

    // Mid-pipeline profile: deletion scan + journal written (JOURNALED), database erase not yet run.
    const midPipelineUser = await createSeedUser(sourceOwner, 'drill_midpipeline', true);
    const scanC = await runDeletionScanJob({ pool: sourcePool, workerId });
    const journalC = await runErasureJournalJob({
      pool: sourcePool,
      journalStore,
      workerId,
    });
    if (
      scanC.status !== 'SUCCEEDED' ||
      journalC.status !== 'SUCCEEDED' ||
      scanC.processed !== 1 ||
      journalC.processed !== 1
    ) {
      throw new Error('failed to seed the mid-pipeline profile');
    }

    const controlUser = await createSeedUser(sourceOwner, 'drill_control', false);

    const sourceJobStates = await sourceOwner.query<{ user_id: string; state: string }>(
      `SELECT user_id::text AS user_id, state FROM erasure_jobs ORDER BY user_id`,
    );
    const journalFiles = (await readdir(path.join(journalDir, 'erasure'))).filter((name) =>
      name.endsWith('.json'),
    );
    log(
      `   seeded: fullyErased=${erasedUser} midPipeline=${midPipelineUser} resurrected=${resurrectedUser} control=${controlUser}`,
    );
    log(
      `   source erasure jobs: ${sourceJobStates.rows
        .map((row) => `${row.user_id}=${row.state}`)
        .join(', ')}; journal files=${journalFiles.length}`,
    );

    await Promise.all([sourcePool.end(), sourceEraserPool.end()]);
    pools.splice(pools.indexOf(sourcePool), 1);
    pools.splice(pools.indexOf(sourceEraserPool), 1);
    await sourceOwner.end();
    clients.splice(clients.indexOf(sourceOwner), 1);

    // ---- Dump source and restore into a fresh isolated container ------------------------
    const dumpStarted = Date.now();
    log('== pg_dump --format=plain source database ==');
    const dump = runChecked('pg_dump', DOCKER, [
      'exec',
      '-e',
      `PGPASSWORD=${sourcePassword}`,
      sourceContainer,
      'pg_dump',
      '-h',
      '127.0.0.1',
      '-U',
      'postgres',
      '-d',
      'seer_worker_test',
      '--format=plain',
      '--no-owner',
    ]);
    const dumpBuffer = dump.stdout;
    stageMs.dump = Date.now() - dumpStarted;
    log(`   dump bytes=${dumpBuffer.length}`);

    const restoreStarted = Date.now();
    log('== Restoring dump into fresh isolated target container ==');
    await startContainer(targetContainer, targetPort, targetPassword);
    const targetBootstrapUrl = ownerUrlFor(targetPort, targetPassword);
    applyMigrations(targetBootstrapUrl);
    provisionRoles(targetBootstrapUrl, targetPasswords);
    dockerPsql(
      targetContainer,
      targetPassword,
      'seer_worker_test',
      ['-c', 'CREATE DATABASE seer_restored'],
    );
    dockerPsql(targetContainer, targetPassword, 'seer_restored', [], dumpBuffer);
    const targetOwnerUrl = ownerUrlFor(targetPort, targetPassword, 'seer_restored');
    const targetWorkerUrl = roleUrl(
      targetOwnerUrl,
      'seer_lifecycle_worker',
      targetPasswords.lifecycleWorker,
    );
    const targetEraserUrl = roleUrl(targetOwnerUrl, 'seer_eraser', targetPasswords.eraser);
    stageMs.restore = Date.now() - restoreStarted;
    log(`   restored into seer_restored; target container ${targetContainer}`);

    // ---- Reconciliation per architecture section 8.3 -----------------------------------
    const reconcileStarted = Date.now();
    log('== Reconciling every journal entry against the restored instance ==');
    const targetOwner = new pg.Client({ connectionString: targetOwnerUrl });
    await targetOwner.connect();
    clients.push(targetOwner);
    const targetPool = createWorkerPool(targetWorkerUrl);
    const targetEraserPool = createEraserPool(targetEraserUrl);
    pools.push(targetPool, targetEraserPool);

    const entries: JournalEntry[] = [];
    const objectFiles = (await readdir(path.join(journalDir, 'erasure'))).filter((name) =>
      name.endsWith('.json'),
    );
    for (const file of objectFiles.sort()) {
      const userId = file.slice(0, -'.json'.length);
      const entry = await journalStore.get(userId);
      if (entry === null) throw new Error(`journal file missing on read-back: ${file}`);
      entries.push(entry);
    }
    log(`   journal entries to reconcile: ${entries.length}`);

    let alreadyComplete = 0;
    let reErased = 0;
    for (const entry of entries) {
      const userRow = await targetOwner.query<{ id: string }>(
        'SELECT id::text AS id FROM users WHERE id = $1',
        [entry.userId],
      );
      const userPresent = (userRow.rowCount ?? 0) > 0;
      const jobRow = await targetOwner.query<{ state: string; journal_version: string | null }>(
        `SELECT state, journal_version FROM erasure_jobs WHERE user_id = $1`,
        [entry.userId],
      );
      const job = jobRow.rows[0];

      if (!userPresent && job?.state === 'COMPLETE') {
        if (job.journal_version !== entry.version) {
          throw new Error('completed erasure job journal version does not match journal entry');
        }
        alreadyComplete += 1;
        log(`   user=${entry.userId} absent and job COMPLETE -> recorded`);
        continue;
      }

      if (job?.state === 'COMPLETE' && userPresent) {
        throw new Error('restored instance has a present user with a COMPLETE erasure job');
      }

      // Recreate or advance the job through JOURNAL_PENDING -> JOURNALED using the existing journal
      // version, without writing a second journal object.
      if (job === undefined) {
        const client = await targetPool.connect();
        try {
          await client.query('BEGIN');
          await client.query('SET LOCAL ROLE lifecycle_worker');
          await client.query(
            `INSERT INTO erasure_jobs (user_id, state, requested_at, attempts, updated_at)
             VALUES ($1::uuid, 'JOURNAL_PENDING', $2, 0, clock_timestamp())`,
            [entry.userId, new Date(entry.erasedAt)],
          );
          await client.query(
            `UPDATE erasure_jobs
                SET state = 'JOURNALED',
                    journal_written_at = clock_timestamp(),
                    journal_version = $2,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'JOURNAL_PENDING'`,
            [entry.userId, entry.version],
          );
          await client.query('COMMIT');
        } catch (error) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // ignore
          }
          throw error;
        } finally {
          client.release();
        }
        log(`   user=${entry.userId} present, missing job recreated JOURNAL_PENDING -> JOURNALED (existing version)`);
      } else if (job.state === 'JOURNAL_PENDING') {
        const client = await targetPool.connect();
        try {
          await client.query('BEGIN');
          await client.query('SET LOCAL ROLE lifecycle_worker');
          await client.query(
            `UPDATE erasure_jobs
                SET state = 'JOURNALED',
                    journal_written_at = clock_timestamp(),
                    journal_version = $2,
                    updated_at = clock_timestamp()
              WHERE user_id = $1::uuid AND state = 'JOURNAL_PENDING'`,
            [entry.userId, entry.version],
          );
          await client.query('COMMIT');
        } catch (error) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // ignore
          }
          throw error;
        } finally {
          client.release();
        }
      } else if (job.state === 'JOURNALED') {
        if (job.journal_version !== entry.version) {
          throw new Error('JOURNALED job version does not match journal entry');
        }
      } else if (job.state !== 'DB_ERASED') {
        throw new Error(`unexpected erasure job state during reconciliation: ${job.state}`);
      }

      if (userPresent && job?.state !== 'DB_ERASED') {
        const eraserClient = await targetEraserPool.connect();
        try {
          await eraserClient.query('BEGIN');
          await eraserClient.query('SET LOCAL ROLE eraser');
          await eraserClient.query('SELECT erase_user_data($1::uuid)', [entry.userId]);
          await eraserClient.query('COMMIT');
        } catch (error) {
          try {
            await eraserClient.query('ROLLBACK');
          } catch {
            // ignore
          }
          throw error;
        } finally {
          eraserClient.release();
        }
        reErased += 1;
        log(`   user=${entry.userId} present (resurrected) -> erased by eraser`);
      } else if (job?.state !== 'DB_ERASED') {
        // User already absent but job still needs to move through DB_ERASED.
        const eraserClient = await targetEraserPool.connect();
        try {
          await eraserClient.query('BEGIN');
          await eraserClient.query('SET LOCAL ROLE eraser');
          await eraserClient.query('SELECT erase_user_data($1::uuid)', [entry.userId]);
          await eraserClient.query('COMMIT');
        } finally {
          eraserClient.release();
        }
        reErased += 1;
      }
    }

    const ack = await runErasureAckJob({
      pool: targetPool,
      journalStore,
      workerId: 'restore-drill-reconcile',
    });
    if (ack.status !== 'SUCCEEDED' || ack.processed !== reErased) {
      throw new Error(
        `reconciler acknowledgement failed: status=${ack.status} processed=${ack.processed} expected=${reErased}`,
      );
    }
    log(`   reconciler verified read-back and acknowledged ${ack.processed} job(s)`);

    // ---- Zero-residual check ------------------------------------------------------------
    let residualRows = 0;
    for (const entry of entries) {
      residualRows += await residualRowsFor(targetOwner, entry.userId);
      const job = await targetOwner.query<{
        state: string;
        journal_version: string | null;
        journal_acked_at: Date | null;
      }>(
        `SELECT state, journal_version, journal_acked_at FROM erasure_jobs WHERE user_id = $1`,
        [entry.userId],
      );
      const row = job.rows[0];
      if (
        row === undefined ||
        row.state !== 'COMPLETE' ||
        row.journal_version !== entry.version ||
        row.journal_acked_at === null
      ) {
        residualRows += 1;
      }
    }
    const control = await targetOwner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE id = $1`,
      [controlUser],
    );
    if ((control.rows[0]?.n ?? 0) !== 1) {
      throw new Error('control user was unexpectedly affected by reconciliation');
    }
    const zeroResidual = residualRows === 0;

    // Mark the restore in the reconciled instance.
    const auditClient = await targetPool.connect();
    try {
      await auditClient.query('BEGIN');
      await auditClient.query('SET LOCAL ROLE lifecycle_worker');
      await auditClient.query(
        `INSERT INTO audit_events (actor_id, action, target_type, target_id, outcome, metadata)
         VALUES (NULL, 'ops.backup.restore', 'erasure_job', NULL, 'SUCCESS', $1::jsonb)`,
        [JSON.stringify({ scope: 'logical-restore-drill', count: entries.length })],
      );
      await auditClient.query('COMMIT');
      log('   wrote ops.backup.restore audit');
    } catch (error) {
      try {
        await auditClient.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    } finally {
      auditClient.release();
    }

    stageMs.reconcile = Date.now() - reconcileStarted;
    const summary: JournalSummary = {
      journalEntries: entries.length,
      alreadyComplete,
      reErased,
      zeroResidual,
      residualRows,
    };
    const totalMs = Date.now() - startedAt;
    log('');
    log('== Restore drill result (LOGICAL-RESTORE-ONLY; PITR/WORM deferred to hosting/M7) ==');
    log(`journal entries: ${summary.journalEntries}`);
    log(`already absent + COMPLETE recorded: ${summary.alreadyComplete}`);
    log(`reconciled / re-erased + acknowledged: ${summary.reErased}`);
    log(
      `zero-residual: ${summary.zeroResidual ? 'PASS' : 'FAIL'} (residual rows across ${summary.journalEntries} journaled users: ${summary.residualRows})`,
    );
    log(
      `elapsed: total=${totalMs}ms dump=${stageMs.dump ?? 0}ms restore=${stageMs.restore ?? 0}ms reconcile=${stageMs.reconcile ?? 0}ms`,
    );
    if (!summary.zeroResidual) {
      process.exitCode = 1;
    }
  } finally {
    for (const client of clients) {
      try {
        await client.end();
      } catch {
        // ignore
      }
    }
    for (const pool of pools) {
      try {
        await pool.end();
      } catch {
        // ignore
      }
    }
    removeContainer(sourceContainer);
    removeContainer(targetContainer);
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Restore drill failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
