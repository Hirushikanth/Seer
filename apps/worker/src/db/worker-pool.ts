// Worker database pool built from the lifecycle_worker login credential only.
// Every job transaction assumes the NOLOGIN lifecycle_worker role with SET LOCAL ROLE.

import pg from 'pg';

export const WORKER_POOL_MAX = 2;
export const WORKER_STATEMENT_TIMEOUT_MS = 30_000;
export const WORKER_LOCK_TIMEOUT_MS = 5_000;
export const WORKER_IDLE_IN_TRANSACTION_TIMEOUT_MS = 120_000;

export function createWorkerPool(connectionString: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: WORKER_POOL_MAX,
    statement_timeout: WORKER_STATEMENT_TIMEOUT_MS,
    lock_timeout: WORKER_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: WORKER_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    application_name: 'seer-worker',
  });
}
