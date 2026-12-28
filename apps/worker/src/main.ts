// Seer worker entrypoint: rate fetch gap-fill at startup, then a configurable daily interval.
// Importing this module never starts the worker loop; execution is gated on being the process
// entrypoint and on RATE_FETCH_ENABLED.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatHeartbeat } from './heartbeat.js';
import { createWorkerPool } from './db/worker-pool.js';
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

  // parseWorkerConfig guarantees the worker credential URL when enabled.
  const pool = createWorkerPool(config.databaseUrl ?? '');
  const provider = new FrankfurterRateProvider({
    baseUrl: config.providerBaseUrl,
    timeoutMs: config.providerTimeoutMs,
  });

  console.log(
    `Seer worker ${config.workerId} starting: intervalMs=${config.intervalMs} horizonDays=${config.horizonDays} ` +
      `provider=${config.providerBaseUrl} timeoutMs=${config.providerTimeoutMs} role=lifecycle_worker`,
  );

  let currentRun: Promise<void> | null = null;
  const run = (mode: RateFetchMode): Promise<void> => {
    if (currentRun) {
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
          logger: (message) => console.log(message),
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
    currentRun = promise;
    return promise.finally(() => {
      if (currentRun === promise) currentRun = null;
    });
  };

  await run('gap-fill');
  const timer = setInterval(() => {
    void run('daily');
  }, config.intervalMs);

  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (signal: NodeJS.Signals): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`Received ${signal}; shutting down worker`);
      clearInterval(timer);
      void (async () => {
        try {
          if (currentRun) await currentRun;
        } finally {
          await pool.end();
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
