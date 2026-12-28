import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { LEDGER_AUDIT_EVENT_TYPES, writeLedgerAudit } from '../../audit/index.js';
import { SeerError } from '../../common/errors/index.js';
import { DatabasePools } from '../../db/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import type { TagActor, TagDto, TagListDto, TagRow, TagWithUsedRow } from './tag.types.js';
import { parseTagListQuery, parseTagWriteBody } from './tag.validation.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TAG_SELECT = `SELECT t.id::text AS id, t.name, t.archived_at,
       EXISTS (
         SELECT 1 FROM transaction_tags tt
          WHERE tt.user_id = t.user_id AND tt.tag_id = t.id
       ) AS used
  FROM tags t`;

function assertUuidOrNotFound(id: string): void {
  if (!UUID_PATTERN.test(id)) throw SeerError.fromCode('NOT_FOUND');
}

function toTagDto(row: TagWithUsedRow): TagDto {
  return {
    id: row.id,
    name: row.name,
    archivedAt: row.archived_at === null ? null : row.archived_at.toISOString(),
    used: row.used,
  };
}

function dtoRecord(dto: TagDto): Record<string, unknown> {
  return dto as unknown as Record<string, unknown>;
}

@Injectable()
export class TagsService implements OnModuleDestroy {
  private pools: DatabasePools | undefined;

  private getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
  }

  async onModuleDestroy(): Promise<void> {
    const pools = this.pools;
    this.pools = undefined;
    if (pools) await pools.end();
  }

  private async loadTag(
    client: PoolClient,
    userId: string,
    id: string,
  ): Promise<TagWithUsedRow> {
    const result = await client.query<TagWithUsedRow>(
      `${TAG_SELECT} WHERE t.user_id = $1 AND t.id = $2`,
      [userId, id],
    );
    const row = result.rows[0];
    if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
    return row;
  }

  private async lockTag(
    client: PoolClient,
    userId: string,
    id: string,
  ): Promise<TagRow | null> {
    const result = await client.query<TagRow>(
      `SELECT id::text AS id, name, archived_at FROM tags
        WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [userId, id],
    );
    return result.rows[0] ?? null;
  }

  private async isUsed(client: PoolClient, userId: string, id: string): Promise<boolean> {
    const result = await client.query<{ used: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM transaction_tags WHERE user_id = $1 AND tag_id = $2
       ) AS used`,
      [userId, id],
    );
    return result.rows[0]?.used === true;
  }

  async list(actor: TagActor, query: unknown): Promise<TagListDto> {
    const parsed = parseTagListQuery(query);
    return this.getPools().withUserTx(actor.userId, async (client) => {
      const archivedClause = parsed.includeArchived ? '' : ' AND t.archived_at IS NULL';
      const result = await client.query<TagWithUsedRow>(
        `${TAG_SELECT} WHERE t.user_id = $1${archivedClause} ORDER BY t.name, t.id`,
        [actor.userId],
      );
      return { items: result.rows.map(toTagDto) };
    });
  }

  async create(
    context: IdempotencyRequestContext,
    actor: TagActor,
    body: unknown,
  ): Promise<TagDto> {
    const parsed = parseTagWriteBody(body);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO tags (user_id, name) VALUES ($1, $2) RETURNING id::text AS id`,
        [actor.userId, parsed.name],
      );
      const id = inserted.rows[0]?.id;
      if (id === undefined) throw new Error('tag insert returned no row');
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.TAG_CREATE,
        actorId: actor.userId,
        targetId: id,
        requestId: actor.requestId,
      });
      const dto = toTagDto(await this.loadTag(client, actor.userId, id));
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: dtoRecord(dto),
        resourceId: dto.id,
      });
      return dto;
    });
  }

  async update(
    context: IdempotencyRequestContext,
    actor: TagActor,
    id: string,
    body: unknown,
  ): Promise<TagDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockTag(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      const parsed = parseTagWriteBody(body);
      if (parsed.name !== row.name) {
        if (await this.isUsed(client, actor.userId, row.id)) {
          throw SeerError.fromCode('RESOURCE_IN_USE');
        }
        await client.query(
          `UPDATE tags SET name = $3 WHERE user_id = $1 AND id = $2`,
          [actor.userId, row.id, parsed.name],
        );
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.TAG_UPDATE,
          actorId: actor.userId,
          targetId: row.id,
          requestId: actor.requestId,
        });
      }
      const dto = toTagDto(await this.loadTag(client, actor.userId, row.id));
      await recordIdempotencySuccess(client, context, {
        status: 200,
        body: dtoRecord(dto),
        resourceId: dto.id,
      });
      return dto;
    });
  }

  async archive(
    context: IdempotencyRequestContext,
    actor: TagActor,
    id: string,
  ): Promise<TagDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockTag(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (row.archived_at === null) {
        await client.query(
          `UPDATE tags SET archived_at = now() WHERE user_id = $1 AND id = $2`,
          [actor.userId, row.id],
        );
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.TAG_ARCHIVE,
          actorId: actor.userId,
          targetId: row.id,
          requestId: actor.requestId,
        });
      }
      const dto = toTagDto(await this.loadTag(client, actor.userId, row.id));
      await recordIdempotencySuccess(client, context, {
        status: 200,
        body: dtoRecord(dto),
        resourceId: dto.id,
      });
      return dto;
    });
  }

  async unarchive(
    context: IdempotencyRequestContext,
    actor: TagActor,
    id: string,
  ): Promise<TagDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockTag(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (row.archived_at !== null) {
        await client.query(
          `UPDATE tags SET archived_at = NULL WHERE user_id = $1 AND id = $2`,
          [actor.userId, row.id],
        );
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.TAG_UPDATE,
          actorId: actor.userId,
          targetId: row.id,
          requestId: actor.requestId,
          metadata: { result_code: 'UNARCHIVED' },
        });
      }
      const dto = toTagDto(await this.loadTag(client, actor.userId, row.id));
      await recordIdempotencySuccess(client, context, {
        status: 200,
        body: dtoRecord(dto),
        resourceId: dto.id,
      });
      return dto;
    });
  }

  async remove(
    context: IdempotencyRequestContext,
    actor: TagActor,
    id: string,
  ): Promise<void> {
    assertUuidOrNotFound(id);
    await this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockTag(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (await this.isUsed(client, actor.userId, row.id)) {
        throw SeerError.fromCode('RESOURCE_IN_USE');
      }
      await client.query('DELETE FROM tags WHERE user_id = $1 AND id = $2', [
        actor.userId,
        row.id,
      ]);
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.TAG_DELETE,
        actorId: actor.userId,
        targetId: row.id,
        requestId: actor.requestId,
      });
      await recordIdempotencySuccess(client, context, {
        status: 204,
        resourceId: row.id,
      });
    });
  }
}
