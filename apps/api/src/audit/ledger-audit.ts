import type { QueryExecutor } from '../db/database-pools.js';
import { insertAuditEvent } from './audit-writer.js';
import {
  LEDGER_AUDIT_EVENT_TYPES,
  type AuditMetadata,
  type AuditOutcome,
} from './audit-types.js';

// Thin convenience wrapper over the M1 audit writer for ledger/budget/rate mutations.
// Callers pass the open business transaction client so a successful audit row commits with the
// change and an invalid/failed insert rolls the change back (architecture section 7.6).
// Only registered (action, target_type) pairs are accepted; metadata uses the schema's
// allow-listed keys (reason_code, scope, result_code, rate_limit_scope, privacy_notice_version,
// method, count) and is validated by insertAuditEvent before touching the database.

export type LedgerAuditEventType =
  (typeof LEDGER_AUDIT_EVENT_TYPES)[keyof typeof LEDGER_AUDIT_EVENT_TYPES];
export type LedgerAuditEventKey = keyof typeof LEDGER_AUDIT_EVENT_TYPES;

const LEDGER_EVENT_SET: ReadonlySet<string> = new Set(
  Object.values(LEDGER_AUDIT_EVENT_TYPES).map((event) => `${event.action}:${event.targetType}`),
);

export interface LedgerAuditInput {
  // Pass one of the LEDGER_AUDIT_EVENT_TYPES constants.
  readonly event: LedgerAuditEventType;
  readonly actorId: string;
  readonly targetId: string;
  readonly requestId: string;
  // Defaults to SUCCESS; failed ledger mutations are normally returned as errors rather than
  // audited, but the outcome stays explicit.
  readonly outcome?: AuditOutcome;
  readonly metadata?: AuditMetadata;
  // Optional HMAC-SHA-256 digest of the client address (never a raw address).
  readonly addressHash?: Buffer | null;
}

export async function writeLedgerAudit(
  client: QueryExecutor,
  input: LedgerAuditInput,
): Promise<void> {
  const key = `${input.event.action}:${input.event.targetType}`;
  if (!LEDGER_EVENT_SET.has(key)) {
    throw new Error(`Unregistered ledger audit event: ${input.event.action}`);
  }
  await insertAuditEvent(client, {
    action: input.event.action,
    targetType: input.event.targetType,
    actorId: input.actorId,
    targetId: input.targetId,
    outcome: input.outcome ?? 'SUCCESS',
    requestId: input.requestId,
    addressHash: input.addressHash,
    metadata: input.metadata,
  });
}
