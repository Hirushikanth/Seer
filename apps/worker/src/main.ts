// Seer worker entrypoint: startup passes for rate fetch and lifecycle jobs, then one
// env-configurable interval per job. Importing this module never starts the worker loop;
// execution is gated on being the process entrypoint.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatHeartbeat } from './heartbeat.js';
import {
  createAuditMaintenancePool,
  createEraserPool,
  createWorkerPool,
} from './db/worker-pool.js';
import { runAuditRetentionJob } from './lifecycle/audit-retention.job.js';
import { runDeletionScanJob } from './lifecycle/deletion-scan.job.js';
import { runErasureAckJob } from './lifecycle/erasure-ack.job.js';
import { runErasureDbJob } from './lifecycle/erasure-db.job.js';
import { runErasureJournalJob } from './lifecycle/erasure-journal.job.js';
import { runExpirySweepJob } from './lifecycle/expiry-sweep.job.js';
import { FilesystemJournalStore } from './lifecycle/journal-store.js';
import type { RunJobResult } from './lifecycle/job-runner.js';
import { runRetentionPurgeJob } from './lifecycle/retention-purge.job.js';
import { FrankfurterRateProvider } from './rates/frankfurter-provider.js';
import { ALL_RATE_PAIRS } from './rates/pairs.js';
import { runRateFetchJob, type RateFetchMode } from './rates/rate-fetch.job.js';
import { parseWorkerConfig } from './worker-config.js';

export async function startWorker(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = parseWorkerConfig(env);
  console.log(formatHeartbeat(new Date()));

  if (!config.enabled) {
    console.log('Rate fetch disabled (RATE_FETCH_ENABLED=false); worker exiting without jobs.');
    return;
  }
  if (
    config.databaseUrl === null ||
    config.eraserDatabaseUrl === null ||
    config.auditMaintenanceDatabaseUrl === null
  ) {
    throw new Error('worker database URLs are required when enabled');
  }

  const pool = createWorkerPool(config.databaseUrl);
  const eraserPool = createEraserPool(config.eraserDatabaseUrl);
  const auditPool = createAuditMaintenancePool(config.auditMaintenanceDatabaseUrl);
  const journalStore = new FilesystemJournalStore({ directory: config.journalDir });
  const provider = new FrankfurterRateProvider({
    baseUrl: config.providerBaseUrl,
    timeoutMs: config.providerTimeoutMs,
  });
  const logger = (message: string): void => console.log(message);

  console.log(
    `Seer worker ${config.workerId} starting: rateFetch=${config.intervalMs}ms horizonDays=${config.horizonDays} ` +
      `provider=${config.providerBaseUrl} timeoutMs=${config.providerTimeoutMs} journalDir=${config.journalDir} ` +
      `deletionScan=${config.deletionScanIntervalMs}ms erasureJournal=${config.erasureJournalIntervalMs}ms ` +
      `erasureDb=${config.erasureDbIntervalMs}ms erasureAck=${config.erasureAckIntervalMs}ms ` +
      `expirySweep=${config.expirySweepIntervalMs}ms retentionPurge=${config.retentionPurgeIntervalMs}ms ` +
      `auditRetention=${config.auditRetentionIntervalMs}ms`,
  );

  const activeLifecycle = new Map<string, Promise<void>>();
  const timers: NodeJS.Timeout[] = [];

  const runLifecycleTick = (
    key: string,
    run: () => Promise<RunJobResult>,
  ): Promise<void> => {
    if (activeLifecycle.has(key)) {
      console.log(`${key}: previous run still active; skipping tick`);
      return Promise.resolve();
    }
    const promise = (async () => {
      try {
        const result = await run();
        console.log(
          `${key} finished: status=${result.status} runKey=${result.runKey} processed=${result.processed}` +
            (result.resultCode ? ` resultCode=${result.resultCode}` : ''),
        );
      } catch (error) {
        console.error(
          `${key} crashed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
    activeLifecycle.set(key, promise);
    return promise.finally(() => {
      if (activeLifecycle.get(key) === promise) activeLifecycle.delete(key);
    });
  };

  let currentRateRun: Promise<void> | null = null;
  const runRateFetch = (mode: RateFetchMode): Promise<void> => {
    if (currentRateRun) {
      console.log(`rate-fetch ${mode}: previous run still active; skipping tick`);
      return Promise.resolve();
    }
    const promise = (async () => {
      try {
        const result = await runRateFetchJob({
          pool,
          provider,
          workerId: config.workerId,
          mode,
          horizonDays: config.horizonDays,
          pairs: ALL_RATE_PAIRS,
          logger,
        });
        console.log(
          `rate-fetch ${mode} finished: status=${result.status} runKey=${result.runKey} ` +
            `inserted=${result.inserted} skippedPairs=${result.skippedPairs} errors=${result.errors.length}`,
        );
      } catch (error) {
        console.error(
          `rate-fetch ${mode} crashed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
    currentRateRun = promise;
    return promise.finally(() => {
      if (currentRateRun === promise) currentRateRun = null;
    });
  };

  const lifecycleJobs: ReadonlyArray<{
    readonly key: string;
    readonly intervalMs: number;
    readonly run: () => Promise<RunJobResult>;
  }> = [
    {
      key: 'deletion-scan',
      intervalMs: config.deletionScanIntervalMs,
      run: () =>
        runDeletionScanJob({ pool, workerId: config.workerId, logger }),
    },
    {
      key: 'erasure-journal',
      intervalMs: config.erasureJournalIntervalMs,
      run: () =>
        runErasureJournalJob({
          pool,
          journalStore,
          workerId: config.workerId,
          logger,
        }),
    },
    {
      key: 'erasure-db',
      intervalMs: config.erasureDbIntervalMs,
      run: () =>
        runErasureDbJob({
          pool,
          eraserPool,
          workerId: config.workerId,
          logger,
        }),
    },
    {
      key: 'erasure-ack',
      intervalMs: config.erasureAckIntervalMs,
      run: () =>
        runErasureAckJob({ pool, journalStore, workerId: config.workerId, logger }),
    },
    {
      key: 'expiry-sweep',
      intervalMs: config.expirySweepIntervalMs,
      run: () => runExpirySweepJob({ pool, workerId: config.workerId, logger }),
    },
    {
      key: 'retention-purge',
      intervalMs: config.retentionPurgeIntervalMs,
      run: () =>
        runRetentionPurgeJob({ pool, workerId: config.workerId, logger }),
    },
    {
      key: 'audit-retention',
      intervalMs: config.auditRetentionIntervalMs,
      run: () =>
        runAuditRetentionJob({
          lifecyclePool: pool,
          auditPool,
          workerId: config.workerId,
          logger,
        }),
    },
  ];

  // Startup pass: rate gap-fill, then lifecycle pipeline order so a sleeping host can complete
  // deletion → journal → erase → acknowledge in one wake-up when jobs are idempotent.
  await runRateFetch('gap-fill');
  for (const job of lifecycleJobs) {
    await runLifecycleTick(job.key, job.run);
  }

  timers.push(
    setInterval(() => {
      void runRateFetch('daily');
    }, config.intervalMs),
  );
  for (const job of lifecycleJobs) {
    timers.push(
      setInterval(() => {
        void runLifecycleTick(job.key, job.run);
      }, job.intervalMs),
    );
  }

  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (signal: NodeJS.Signals): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`Received ${signal}; shutting down worker`);
      for (const timer of timers) clearInterval(timer);
      void (async () => {
        try {
          const pending: Promise<void>[] = [...activeLifecycle.values()];
          if (currentRateRun) pending.push(currentRateRun);
          await Promise.allSettled(pending);
        } finally {
          await Promise.allSettled([pool.end(), eraserPool.end(), auditPool.end()]);
          console.log('Worker stopped cleanly.');
          resolve();
        }
      })();
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
  });
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
const isEntrypoint = entryPath !== null && fileURLToPath(import.meta.url) === entryPath;

if (isEntrypoint) {
  startWorker().catch((error: unknown) => {
    console.error(
      `Worker failed to start: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
