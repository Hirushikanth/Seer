import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { canonicalizeJson } from '../common/json-canonicalize.js';
import { DatabasePools } from '../db/database-pools.js';
import type { IdempotencyRequestContext } from './context.js';
import { recordIdempotencyFailure } from './record.js';

export interface StoredIdempotencyResponse {
  readonly status: number;
  // Canonical JSON text of the stored object, or null for 204.
  readonly body: string | null;
}

export type IdempotencyLookupResult =
  | { readonly kind: 'proceed' }
  | { readonly kind: 'replay'; readonly response: StoredIdempotencyResponse }
  | { readonly kind: 'reused' };

export type IdempotencyFailureRecordResult =
  | { readonly kind: 'recorded' }
  | IdempotencyLookupResult;

interface IdempotencyRow {
  request_hash: Buffer;
  response_status: number;
  response_body: unknown;
  expired: boolean;
}

function isUniqueViolationOn(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as Record<string, unknown>;
  return record['code'] === '23505' && record['constraint'] === constraint;
}

@Injectable()
export class IdempotencyService implements OnModuleDestroy {
  private pools: DatabasePools | undefined;

  // Pools are created lazily from the role URLs so compiling/testing modules without database
  // environment variables stays side-effect free (same pattern as M1 DatabaseConnection).
  protected getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
  }

  async onModuleDestroy(): Promise<void> {
    const pools = this.pools;
    this.pools = undefined;
    if (pools) await pools.end();
  }

  // Protocol step 1: look up (user_id, scope, key) under app_user before any business work.
  // An expired row is ignored and deleted in the same transaction; an unexpired row with the
  // same request hash returns replay; a different hash returns reused.
  async precheck(context: IdempotencyRequestContext): Promise<IdempotencyLookupResult> {
    return this.lookup(context);
  }

  // Protocol steps 3-4: read the winner after an insert conflict or any failed transaction.
  // Identical semantics to the pre-check lookup (expired rows are deleted and treated as absent).
  async resolveAfterFailure(
    context: IdempotencyRequestContext,
  ): Promise<IdempotencyLookupResult> {
    return this.lookup(context);
  }

  private async lookup(context: IdempotencyRequestContext): Promise<IdempotencyLookupResult> {
    return this.getPools().withUserTx(context.userId, async (client) => {
      const result = await client.query<IdempotencyRow>(
        `SELECT request_hash, response_status, response_body,
                (expires_at <= now()) AS expired
           FROM idempotency_keys
          WHERE user_id = $1 AND scope = $2 AND key = $3`,
        [context.userId, context.scope, context.key],
      );
      const row = result.rows[0];
      if (!row) return { kind: 'proceed' };

      if (row.expired) {
        await client.query(
          `DELETE FROM idempotency_keys
            WHERE user_id = $1 AND scope = $2 AND key = $3 AND expires_at <= now()`,
          [context.userId, context.scope, context.key],
        );
        return { kind: 'proceed' };
      }

      if (!row.request_hash.equals(context.requestHash)) {
        return { kind: 'reused' };
      }

      if (row.response_status === 204) {
        return { kind: 'replay', response: { status: 204, body: null } };
      }
      if (typeof row.response_body !== 'object' || row.response_body === null) {
        throw new Error('Stored idempotency response body is missing');
      }
      const canonical = canonicalizeJson(row.response_body);
      return {
        kind: 'replay',
        response: { status: row.response_status, body: canonical },
      };
    });
  }

  // Interprets the 4xx business-failure outcome: after the business transaction rolled back,
  // store the error envelope in a small separate app_user transaction. If a concurrent request
  // inserted the same key first, resolve the winner (replay or reused) instead of recording.
  async recordBusinessFailure(
    context: IdempotencyRequestContext,
    status: number,
    errorBody: Record<string, unknown>,
  ): Promise<IdempotencyFailureRecordResult> {
    try {
      await this.getPools().withUserTx(context.userId, async (client) => {
        await recordIdempotencyFailure(client, context, status, errorBody);
      });
      return { kind: 'recorded' };
    } catch (error) {
      if (isUniqueViolationOn(error, 'idempotency_keys_pkey')) {
        return this.resolveAfterFailure(context);
      }
      throw error;
    }
  }
}
