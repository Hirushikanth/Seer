import { Injectable } from '@nestjs/common';
import { LEDGER_AUDIT_EVENT_TYPES, writeLedgerAudit } from '../../audit/index.js';
import { canonicalizeJson, type ErrorField } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import type { QueryExecutor } from '../../db/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import { EntryValidator } from '../transactions/entry-validation.js';
import { LedgerDatabase } from '../transactions/ledger-database.js';
import { PostingEngine } from '../transactions/posting-engine.js';
import { loadTransactionDto } from '../transactions/transaction-dto.js';
import type { TransactionDto } from '../transactions/transactions.types.js';
import { decodeDraftCursor, encodeDraftCursor } from './draft.cursor.js';
import { parseDraftInput, parseDraftListQuery } from './draft.validation.js';
import type { Draft, DraftActor, DraftInput, DraftList, DraftRow } from './draft.types.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Contract section 1: a draft payload is at most 16 KB (pg_column_size(jsonb) <= 16384 in the
// schema). Routes reject larger canonical payloads with 413 PAYLOAD_TOO_LARGE; the service also
// checks the exact stored jsonb size against PostgreSQL so the schema CHECK can never surface as
// a generic 422.
export const MAX_DRAFT_PAYLOAD_BYTES = 16384;

const DRAFT_RETURN_COLUMNS = `id::text AS id, payload, created_at, updated_at,
       updated_at + interval '90 days' AS expires_at,
       to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`;

const UNEXPIRED_CLAUSE = `updated_at + interval '90 days' > now()`;

function assertUuidOrNotFound(id: string): void {
  if (!UUID_PATTERN.test(id)) throw SeerError.fromCode('NOT_FOUND');
}

function toDraftDto(row: DraftRow): Draft {
  return {
    id: row.id,
    data: row.payload,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  };
}

function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields });
}

@Injectable()
export class DraftsService {
  constructor(
    private readonly db: LedgerDatabase,
    private readonly validator: EntryValidator,
    private readonly engine: PostingEngine,
  ) {}

  private async assertStoredPayloadFits(
    client: QueryExecutor,
    payload: DraftInput,
  ): Promise<void> {
    const canonical = canonicalizeJson(payload);
    if (Buffer.byteLength(canonical, 'utf8') > MAX_DRAFT_PAYLOAD_BYTES) {
      throw SeerError.fromCode('PAYLOAD_TOO_LARGE');
    }
    const result = await client.query<{ size: number | null }>(
      'SELECT pg_column_size($1::jsonb)::int AS size',
      [canonical],
    );
    const size = result.rows[0]?.size ?? null;
    if (size === null || size > MAX_DRAFT_PAYLOAD_BYTES) {
      throw SeerError.fromCode('PAYLOAD_TOO_LARGE');
    }
  }

  async list(actor: DraftActor, query: unknown): Promise<DraftList> {
    const parsed = parseDraftListQuery(query);
    const cursor = parsed.cursor === null ? null : decodeDraftCursor(parsed.cursor);
    return this.db.withUserTx(actor.userId, async (client) => {
      const params: unknown[] = [actor.userId];
      let where = `user_id = $1::uuid AND ${UNEXPIRED_CLAUSE}`;
      if (cursor !== null) {
        params.push(cursor.updatedAtMicros, cursor.id);
        where += ` AND (updated_at, id) < ($${String(params.length - 1)}::timestamptz, $${String(params.length)}::uuid)`;
      }
      params.push(parsed.limit + 1);
      const result = await client.query<DraftRow>(
        `SELECT ${DRAFT_RETURN_COLUMNS}
           FROM transaction_drafts
          WHERE ${where}
          ORDER BY updated_at DESC, id DESC
          LIMIT $${String(params.length)}`,
        params,
      );
      const hasMore = result.rows.length > parsed.limit;
      const pageRows = result.rows.slice(0, parsed.limit);
      const last = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && last !== undefined
          ? encodeDraftCursor({ updatedAtMicros: last.cursor_ts, id: last.id })
          : null;
      return { items: pageRows.map(toDraftDto), nextCursor };
    });
  }

  async get(actor: DraftActor, id: string): Promise<Draft> {
    assertUuidOrNotFound(id);
    return this.db.withUserTx(actor.userId, async (client) => {
      const result = await client.query<DraftRow>(
        `SELECT ${DRAFT_RETURN_COLUMNS}
           FROM transaction_drafts
          WHERE user_id = $1::uuid AND id = $2::uuid AND ${UNEXPIRED_CLAUSE}`,
        [actor.userId, id],
      );
      const row = result.rows[0];
      if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
      return toDraftDto(row);
    });
  }

  async create(
    context: IdempotencyRequestContext,
    actor: DraftActor,
    body: unknown,
  ): Promise<Draft> {
    const payload = parseDraftInput(body);
    return this.db.withUserTx(context.userId, async (client) => {
      await this.assertStoredPayloadFits(client, payload);
      const inserted = await client.query<DraftRow>(
        `INSERT INTO transaction_drafts (user_id, payload)
         VALUES ($1::uuid, $2::jsonb)
         RETURNING ${DRAFT_RETURN_COLUMNS}`,
        [actor.userId, canonicalizeJson(payload)],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error('draft insert returned no row');
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.DRAFT_CREATE,
        actorId: actor.userId,
        targetId: row.id,
        requestId: actor.requestId,
        addressHash: actor.addressHash,
        metadata: { scope: context.scope },
      });
      const dto = toDraftDto(row);
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: dto as unknown as Record<string, unknown>,
        resourceId: dto.id,
      });
      return dto;
    });
  }

  async replace(
    context: IdempotencyRequestContext,
    actor: DraftActor,
    id: string,
    body: unknown,
  ): Promise<Draft> {
    assertUuidOrNotFound(id);
    const payload = parseDraftInput(body);
    return this.db.withUserTx(context.userId, async (client) => {
      const locked = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM transaction_drafts
          WHERE user_id = $1::uuid AND id = $2::uuid AND ${UNEXPIRED_CLAUSE}
          FOR UPDATE`,
        [actor.userId, id],
      );
      if (locked.rows.length === 0) throw SeerError.fromCode('NOT_FOUND');
      await this.assertStoredPayloadFits(client, payload);
      const updated = await client.query<DraftRow>(
        `UPDATE transaction_drafts
            SET payload = $3::jsonb, updated_at = now()
          WHERE user_id = $1::uuid AND id = $2::uuid
          RETURNING ${DRAFT_RETURN_COLUMNS}`,
        [actor.userId, id, canonicalizeJson(payload)],
      );
      const row = updated.rows[0];
      if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.DRAFT_UPDATE,
        actorId: actor.userId,
        targetId: row.id,
        requestId: actor.requestId,
        addressHash: actor.addressHash,
        metadata: { scope: context.scope },
      });
      const dto = toDraftDto(row);
      await recordIdempotencySuccess(client, context, {
        status: 200,
        body: dto as unknown as Record<string, unknown>,
        resourceId: dto.id,
      });
      return dto;
    });
  }

  async remove(
    context: IdempotencyRequestContext,
    actor: DraftActor,
    id: string,
  ): Promise<void> {
    assertUuidOrNotFound(id);
    await this.db.withUserTx(context.userId, async (client) => {
      const locked = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM transaction_drafts
          WHERE user_id = $1::uuid AND id = $2::uuid AND ${UNEXPIRED_CLAUSE}
          FOR UPDATE`,
        [actor.userId, id],
      );
      if (locked.rows.length === 0) throw SeerError.fromCode('NOT_FOUND');
      await client.query(
        'DELETE FROM transaction_drafts WHERE user_id = $1::uuid AND id = $2::uuid',
        [actor.userId, id],
      );
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.DRAFT_DELETE,
        actorId: actor.userId,
        targetId: id,
        requestId: actor.requestId,
        addressHash: actor.addressHash,
        metadata: { scope: context.scope },
      });
      await recordIdempotencySuccess(client, context, { status: 204, resourceId: id });
    });
  }

  async post(
    context: IdempotencyRequestContext,
    actor: DraftActor,
    id: string,
  ): Promise<TransactionDto> {
    assertUuidOrNotFound(id);
    return this.db.withUserTx(context.userId, async (client) => {
      const locked = await client.query<{
        id: string;
        payload: unknown;
        expired: boolean;
      }>(
        `SELECT id::text AS id, payload,
                (updated_at + interval '90 days' <= now()) AS expired
           FROM transaction_drafts
          WHERE user_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [actor.userId, id],
      );
      const row = locked.rows[0];
      if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
      if (row.expired) throw SeerError.fromCode('NOT_FOUND');

      // Full domain validation at post time: completeness, ownership, archive state, dates,
      // currency scale and linked-refund rules. Any failure rolls back this transaction, leaving
      // the draft intact; the 4xx outcome is recorded by the idempotency interceptor.
      if (typeof row.payload !== 'object' || row.payload === null || Array.isArray(row.payload)) {
        throw validationFailed([
          { path: 'body', code: 'INVALID_TYPE', message: 'Request body must be a JSON object.' },
        ]);
      }
      const validated = await this.validator.validateEntry(
        client,
        context.userId,
        row.payload,
      );
      const posted = await this.engine.postValidatedEntry(client, context.userId, validated);
      const dto = await loadTransactionDto(client, context.userId, posted.id);
      await client.query(
        'DELETE FROM transaction_drafts WHERE user_id = $1::uuid AND id = $2::uuid',
        [context.userId, row.id],
      );
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.DRAFT_POST,
        actorId: context.userId,
        targetId: row.id,
        requestId: actor.requestId,
        addressHash: actor.addressHash,
        metadata: { scope: context.scope, result_code: 'POSTED' },
      });
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: dto as unknown as Record<string, unknown>,
        resourceId: posted.id,
      });
      return dto;
    });
  }
}

