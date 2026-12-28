import type { QueryExecutor } from '../db/database-pools.js';
import {
  AUDIT_OUTCOMES,
  SEEDED_AUDIT_EVENT_TYPES,
  validateAuditMetadata,
  type AuditAction,
  type AuditMetadata,
  type AuditOutcome,
  type AuditTargetType,
} from './audit-types.js';

// Append-only audit writer for audit_events
// (docs/planning/03-System-Architecture.md sections 7.5-7.6; docs/planning/06-Implementation-Plan.md
// M1). Each row carries action/target type from the seeded audit_event_types (composite foreign
// key), optional actor and target UUIDs, outcome, request ID, keyed address hash (HMAC bytes, never
// a raw address) and metadata restricted to the 7 allow-listed keys.
//
// Two modes:
// - withinTx(client, event): inserts on the caller's open transaction so a successful audit row
//   commits with the change and a failed insert rolls the change back.
// - bestEffort(event): opens its own app_auth transaction; failures are swallowed so failed-auth
//   or delayed-sign-in audit events never change the API response.

export interface AuditEventInput {
  readonly action: AuditAction;
  readonly targetType: AuditTargetType;
  readonly actorId?: string | null | undefined;
  readonly targetId?: string | null | undefined;
  readonly outcome: AuditOutcome;
  readonly requestId: string;
  // Keyed HMAC-SHA-256 digest (32 bytes); raw network addresses must never be passed here.
  readonly addressHash?: Buffer | null | undefined;
  readonly metadata?: AuditMetadata | undefined;
}

export interface AuditTransactionRunner {
  withAuthTx<T>(fn: (client: QueryExecutor) => Promise<T>): Promise<T>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INSERT_AUDIT_SQL = `INSERT INTO audit_events
  (actor_id, action, target_type, target_id, outcome, request_id, address_hash, metadata)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`;

function validateAuditEvent(event: AuditEventInput): void {
  if (!Object.hasOwn(SEEDED_AUDIT_EVENT_TYPES, event.action)) {
    throw new Error(`Unregistered audit action: ${String(event.action)}`);
  }
  if (SEEDED_AUDIT_EVENT_TYPES[event.action] !== event.targetType) {
    throw new Error(`Audit target type does not match action ${event.action}`);
  }
  if (!(AUDIT_OUTCOMES as readonly string[]).includes(event.outcome)) {
    throw new Error('Invalid audit outcome');
  }
  if (!UUID_PATTERN.test(event.requestId)) {
    throw new Error('Audit requestId must be a UUID');
  }
  if (event.actorId !== undefined && event.actorId !== null && !UUID_PATTERN.test(event.actorId)) {
    throw new Error('Audit actorId must be a UUID');
  }
  if (event.targetId !== undefined && event.targetId !== null && !UUID_PATTERN.test(event.targetId)) {
    throw new Error('Audit targetId must be a UUID');
  }
  if (event.addressHash !== undefined && event.addressHash !== null) {
    if (!Buffer.isBuffer(event.addressHash) || event.addressHash.length !== 32) {
      throw new Error('Audit addressHash must be a 32-byte keyed HMAC digest');
    }
  }
  validateAuditMetadata(event.metadata);
}

export async function insertAuditEvent(
  client: QueryExecutor,
  event: AuditEventInput,
): Promise<void> {
  validateAuditEvent(event);
  const metadata = event.metadata ?? {};
  await client.query(INSERT_AUDIT_SQL, [
    event.actorId ?? null,
    event.action,
    event.targetType,
    event.targetId ?? null,
    event.outcome,
    event.requestId,
    event.addressHash ?? null,
    JSON.stringify(metadata),
  ]);
}

export class AuditWriter {
  constructor(private readonly db: AuditTransactionRunner) {}

  // Same-transaction mode: the row commits only if the caller's transaction commits. A throw here
  // (invalid event or database failure) propagates to roll the change back.
  async withinTx(client: QueryExecutor, event: AuditEventInput): Promise<void> {
    await insertAuditEvent(client, event);
  }

  // Best-effort mode for failed auth and delayed sign-in events: runs in its own app_auth
  // transaction, swallows every error and therefore never alters the response.
  async bestEffort(event: AuditEventInput): Promise<void> {
    try {
      validateAuditEvent(event);
      await this.db.withAuthTx(async (client) => {
        await insertAuditEvent(client, event);
      });
    } catch {
      // Intentionally swallowed: best-effort audit events must not change the response.
    }
  }
}
