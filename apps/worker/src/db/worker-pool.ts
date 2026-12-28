// Worker database pools, one per runtime login credential.
//   - lifecycle_worker pool: scheduled jobs; every transaction assumes the NOLOGIN
//     lifecycle_worker role with SET LOCAL ROLE
//   - eraser pool: ONLY used to call erase_user_data(user_id) in one transaction as eraser
//   - audit_maintenance pool: ONLY used by the audit retention job to delete audit rows older
//     than 12 months as audit_maintenance
// No pool ever uses the owner/migration DATABASE_URL credential. Pool max is 2 and maintenance
// statements get a 30s statement timeout (architecture section 9.2).

import pg from 'pg';

export const WORKER_POOL_MAX = 2;
export const WORKER_STATEMENT_TIMEOUT_MS = 30_000;
export const WORKER_LOCK_TIMEOUT_MS = 5_000;
export const WORKER_IDLE_IN_TRANSACTION_TIMEOUT_MS = 120_000;

function createRolePool(connectionString: string, applicationName: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: WORKER_POOL_MAX,
    statement_timeout: WORKER_STATEMENT_TIMEOUT_MS,
    lock_timeout: WORKER_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: WORKER_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    application_name: applicationName,
  });
}

export function createWorkerPool(connectionString: string): pg.Pool {
  return createRolePool(connectionString, 'seer-worker');
}

export function createEraserPool(connectionString: string): pg.Pool {
  return createRolePool(connectionString, 'seer-worker-eraser');
}

export function createAuditMaintenancePool(connectionString: string): pg.Pool {
  return createRolePool(connectionString, 'seer-worker-audit');
}
