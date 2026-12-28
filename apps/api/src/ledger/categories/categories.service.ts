import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { LEDGER_AUDIT_EVENT_TYPES, writeLedgerAudit } from '../../audit/index.js';
import { SeerError } from '../../common/errors/index.js';
import { DatabasePools } from '../../db/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import type {
  CategoryActor,
  CategoryDto,
  CategoryKind,
  CategoryListDto,
  CategoryRow,
} from './category.types.js';
import {
  parseCategoryCreateBody,
  parseCategoryListQuery,
  parseCategoryUpdateBody,
} from './category.validation.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CATEGORY_COLUMNS = `id::text AS id, name, kind, parent_id::text AS parent_id,
       archived_at, system_key`;

function assertUuidOrNotFound(id: string): void {
  if (!UUID_PATTERN.test(id)) throw SeerError.fromCode('NOT_FOUND');
}

function toCategoryDto(row: CategoryRow): CategoryDto {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    parentId: row.parent_id,
    archivedAt: row.archived_at === null ? null : row.archived_at.toISOString(),
    systemKey: row.system_key,
    builtIn: row.system_key !== null,
  };
}

function dtoRecord(dto: CategoryDto): Record<string, unknown> {
  return dto as unknown as Record<string, unknown>;
}

@Injectable()
export class CategoriesService implements OnModuleDestroy {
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

  private async lockCategory(
    client: PoolClient,
    userId: string,
    id: string,
  ): Promise<CategoryRow | null> {
    const result = await client.query<CategoryRow>(
      `SELECT ${CATEGORY_COLUMNS} FROM categories
        WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [userId, id],
    );
    return result.rows[0] ?? null;
  }

  private async categoryInUse(
    client: PoolClient,
    userId: string,
    id: string,
  ): Promise<boolean> {
    const result = await client.query<{ used: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM ledger_accounts WHERE user_id = $1 AND category_id = $2)
         OR EXISTS (SELECT 1 FROM categories WHERE user_id = $1 AND parent_id = $2)
         OR EXISTS (SELECT 1 FROM budgets WHERE user_id = $1 AND category_id = $2)
       ) AS used`,
      [userId, id],
    );
    return result.rows[0]?.used === true;
  }

  async list(actor: CategoryActor, query: unknown): Promise<CategoryListDto> {
    const parsed = parseCategoryListQuery(query);
    return this.getPools().withUserTx(actor.userId, async (client) => {
      const params: unknown[] = [actor.userId];
      let sql = `SELECT ${CATEGORY_COLUMNS} FROM categories WHERE user_id = $1`;
      if (parsed.kind !== null) {
        params.push(parsed.kind);
        sql += ` AND kind = $${String(params.length)}`;
      }
      if (!parsed.includeArchived) {
        sql += ' AND archived_at IS NULL';
      }
      sql += ' ORDER BY (system_key IS NULL), kind, name, id';
      const result = await client.query<CategoryRow>(sql, params);
      return { items: result.rows.map(toCategoryDto) };
    });
  }

  async create(
    context: IdempotencyRequestContext,
    actor: CategoryActor,
    body: unknown,
  ): Promise<CategoryDto> {
    const parsed = parseCategoryCreateBody(body);
    return this.getPools().withUserTx(context.userId, async (client) => {
      if (parsed.parentId !== null) {
        const parentResult = await client.query<{
          kind: CategoryKind;
          archived_at: Date | null;
        }>(
          `SELECT kind, archived_at FROM categories WHERE user_id = $1 AND id = $2`,
          [actor.userId, parsed.parentId],
        );
        const parent = parentResult.rows[0];
        if (parent === undefined) throw SeerError.fromCode('NOT_FOUND');
        if (parent.kind !== parsed.kind) {
          throw SeerError.fromCode('CATEGORY_KIND_MISMATCH');
        }
        if (parent.archived_at !== null) {
          throw SeerError.fromCode('CATEGORY_PARENT_ARCHIVED');
        }
      }
      const inserted = await client.query<CategoryRow>(
        `INSERT INTO categories (user_id, name, kind, parent_id)
         VALUES ($1, $2, $3, $4)
         RETURNING ${CATEGORY_COLUMNS}`,
        [actor.userId, parsed.name, parsed.kind, parsed.parentId],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error('category insert returned no row');
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.CATEGORY_CREATE,
        actorId: actor.userId,
        targetId: row.id,
        requestId: actor.requestId,
      });
      const dto = toCategoryDto(row);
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
    actor: CategoryActor,
    id: string,
    body: unknown,
  ): Promise<CategoryDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockCategory(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (row.system_key !== null) throw SeerError.fromCode('BUILT_IN_CATEGORY');
      const parsed = parseCategoryUpdateBody(body);

      const newName = parsed.hasName ? (parsed.name as string) : row.name;
      const newKind = parsed.hasKind ? (parsed.kind as CategoryKind) : row.kind;
      const newParentId = parsed.hasParentId
        ? (parsed.parentId as string | null)
        : row.parent_id;

      if (newKind !== row.kind) {
        if (await this.categoryInUse(client, actor.userId, row.id)) {
          throw SeerError.fromCode('CATEGORY_IN_USE');
        }
      }

      if (newParentId !== null) {
        if (newParentId === row.id) throw SeerError.fromCode('CATEGORY_CYCLE');
        if (parsed.hasParentId || newKind !== row.kind) {
          const parentResult = await client.query<{
            kind: CategoryKind;
            archived_at: Date | null;
          }>(
            `SELECT kind, archived_at FROM categories WHERE user_id = $1 AND id = $2`,
            [actor.userId, newParentId],
          );
          const parent = parentResult.rows[0];
          if (parent === undefined) throw SeerError.fromCode('NOT_FOUND');
          if (parent.kind !== newKind) throw SeerError.fromCode('CATEGORY_KIND_MISMATCH');
          if (row.archived_at === null && parent.archived_at !== null) {
            throw SeerError.fromCode('CATEGORY_PARENT_ARCHIVED');
          }
          const cycleResult = await client.query<{ cycle: boolean }>(
            `WITH RECURSIVE ancestors(id) AS (
               SELECT $2::uuid
               UNION
               SELECT c.parent_id FROM categories c
                 JOIN ancestors a ON c.id = a.id
                WHERE c.user_id = $1 AND c.parent_id IS NOT NULL
             )
             SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = $3::uuid) AS cycle`,
            [actor.userId, newParentId, row.id],
          );
          if (cycleResult.rows[0]?.cycle === true) {
            throw SeerError.fromCode('CATEGORY_CYCLE');
          }
        }
      }

      const updated = await client.query<CategoryRow>(
        `UPDATE categories SET name = $3, kind = $4, parent_id = $5
          WHERE user_id = $1 AND id = $2
          RETURNING ${CATEGORY_COLUMNS}`,
        [actor.userId, row.id, newName, newKind, newParentId],
      );
      const updatedRow = updated.rows[0];
      if (updatedRow === undefined) throw new Error('category update returned no row');
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.CATEGORY_UPDATE,
        actorId: actor.userId,
        targetId: row.id,
        requestId: actor.requestId,
      });
      const dto = toCategoryDto(updatedRow);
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
    actor: CategoryActor,
    id: string,
  ): Promise<CategoryDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockCategory(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (row.system_key !== null) throw SeerError.fromCode('BUILT_IN_CATEGORY');

      let current = row;
      if (row.archived_at === null) {
        const children = await client.query(
          `SELECT 1 FROM categories
            WHERE user_id = $1 AND parent_id = $2 AND archived_at IS NULL
            LIMIT 1`,
          [actor.userId, row.id],
        );
        if ((children.rowCount ?? 0) > 0) {
          throw SeerError.fromCode('CATEGORY_HAS_ACTIVE_CHILDREN');
        }
        const updated = await client.query<CategoryRow>(
          `UPDATE categories SET archived_at = now()
            WHERE user_id = $1 AND id = $2
            RETURNING ${CATEGORY_COLUMNS}`,
          [actor.userId, row.id],
        );
        const updatedRow = updated.rows[0];
        if (updatedRow === undefined) throw new Error('category archive returned no row');
        current = updatedRow;
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.CATEGORY_ARCHIVE,
          actorId: actor.userId,
          targetId: row.id,
          requestId: actor.requestId,
        });
      }
      const dto = toCategoryDto(current);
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
    actor: CategoryActor,
    id: string,
  ): Promise<CategoryDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockCategory(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (row.system_key !== null) throw SeerError.fromCode('BUILT_IN_CATEGORY');

      let current = row;
      if (row.archived_at !== null) {
        if (row.parent_id !== null) {
          const parentResult = await client.query<{ archived_at: Date | null }>(
            `SELECT archived_at FROM categories WHERE user_id = $1 AND id = $2`,
            [actor.userId, row.parent_id],
          );
          const parent = parentResult.rows[0];
          if (parent !== undefined && parent.archived_at !== null) {
            throw SeerError.fromCode('CATEGORY_PARENT_ARCHIVED');
          }
        }
        const updated = await client.query<CategoryRow>(
          `UPDATE categories SET archived_at = NULL
            WHERE user_id = $1 AND id = $2
            RETURNING ${CATEGORY_COLUMNS}`,
          [actor.userId, row.id],
        );
        const updatedRow = updated.rows[0];
        if (updatedRow === undefined) throw new Error('category unarchive returned no row');
        current = updatedRow;
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.CATEGORY_UPDATE,
          actorId: actor.userId,
          targetId: row.id,
          requestId: actor.requestId,
          metadata: { result_code: 'UNARCHIVED' },
        });
      }
      const dto = toCategoryDto(current);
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
    actor: CategoryActor,
    id: string,
  ): Promise<void> {
    assertUuidOrNotFound(id);
    await this.getPools().withUserTx(context.userId, async (client) => {
      const row = await this.lockCategory(client, actor.userId, id);
      if (row === null) throw SeerError.fromCode('NOT_FOUND');
      if (row.system_key !== null) throw SeerError.fromCode('BUILT_IN_CATEGORY');
      if (await this.categoryInUse(client, actor.userId, row.id)) {
        throw SeerError.fromCode('RESOURCE_IN_USE');
      }
      await client.query('DELETE FROM categories WHERE user_id = $1 AND id = $2', [
        actor.userId,
        row.id,
      ]);
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.CATEGORY_DELETE,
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
