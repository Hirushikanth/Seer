// Posting engine execution layer. Takes an already-validated posting input and writes the
// transaction (as DRAFT, postings, tags, then POSTED so the schema's guards validate the
// template) inside the caller's app_user transaction. Validation is kept separate in
// EntryValidator so drafts and corrections can reuse this executor.
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { QueryExecutor } from '../../db/index.js';
import type { SystemCode, ValidatedPostingInput, ValidatedPostingLine } from './transactions.types.js';

export interface PostedTransactionResult {
  readonly id: string;
  readonly postedAt: Date;
}

const INSERT_TRANSACTION_SQL = `INSERT INTO transactions
  (id, user_id, type, status, effective_date, original_transaction_id, payee, notes,
   fx_rate, fx_rate_date, fx_rate_source, correction_id, correction_role)
  VALUES ($1::uuid, $2::uuid, $3, 'DRAFT', $4::date, $5::uuid, $6, $7,
          $8::numeric, $9::date, $10, $11::uuid, $12)
  RETURNING id::text AS id`;

const INSERT_POSTING_SQL = `INSERT INTO postings
  (user_id, transaction_id, ledger_account_id, amount, currency)
  VALUES ($1::uuid, $2::uuid, $3::uuid, $4::numeric, $5::char(3))`;

const INSERT_TAG_SQL = `INSERT INTO transaction_tags (user_id, transaction_id, tag_id)
  VALUES ($1::uuid, $2::uuid, $3::uuid)`;

const POST_TRANSACTION_SQL = `UPDATE transactions
  SET status = 'POSTED'
  WHERE user_id = $1::uuid AND id = $2::uuid
  RETURNING posted_at`;

@Injectable()
export class PostingEngine {
  async postValidatedEntry(
    client: QueryExecutor,
    userId: string,
    input: ValidatedPostingInput,
  ): Promise<PostedTransactionResult> {
    const transactionId = input.id ?? randomUUID();
    await client.query(INSERT_TRANSACTION_SQL, [
      transactionId,
      userId,
      input.type,
      input.effectiveDate,
      input.originalTransactionId,
      input.payee,
      input.notes,
      input.fx?.rate ?? null,
      input.fx?.rateDate ?? null,
      input.fx?.source ?? null,
      input.correction?.id ?? null,
      input.correction?.role ?? null,
    ]);

    const ledgerCache = new Map<string, string>();
    for (const line of input.postings) {
      const ledgerAccountId = await this.resolveLedgerAccount(
        client,
        userId,
        line,
        ledgerCache,
      );
      await client.query(INSERT_POSTING_SQL, [
        userId,
        transactionId,
        ledgerAccountId,
        line.amount,
        line.currency,
      ]);
    }

    for (const tagId of input.tagIds) {
      await client.query(INSERT_TAG_SQL, [userId, transactionId, tagId]);
    }

    const posted = await client.query<{ posted_at: Date }>(POST_TRANSACTION_SQL, [
      userId,
      transactionId,
    ]);
    const postedAt = posted.rows[0]?.posted_at;
    if (postedAt === undefined) {
      throw new Error('Posting transaction did not return posted_at');
    }
    return { id: transactionId, postedAt };
  }

  private async resolveLedgerAccount(
    client: QueryExecutor,
    userId: string,
    line: ValidatedPostingLine,
    cache: Map<string, string>,
  ): Promise<string> {
    const target = line.target;
    if (target.kind === 'LEDGER') return target.ledgerAccountId;
    const key = this.cacheKey(line);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    let ledgerAccountId: string | undefined;
    if (target.kind === 'ACCOUNT') {
      const result = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ledger_accounts
          WHERE user_id = $1::uuid AND kind = 'ACCOUNT' AND account_id = $2::uuid`,
        [userId, target.accountId],
      );
      ledgerAccountId = result.rows[0]?.id;
    } else if (target.kind === 'CATEGORY') {
      await client.query(
        `INSERT INTO ledger_accounts (user_id, kind, currency, category_id)
         VALUES ($1::uuid, 'CATEGORY', $2::char(3), $3::uuid)
         ON CONFLICT DO NOTHING`,
        [userId, line.currency, target.categoryId],
      );
      const result = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ledger_accounts
          WHERE user_id = $1::uuid AND kind = 'CATEGORY'
            AND category_id = $2::uuid AND currency = $3::char(3)`,
        [userId, target.categoryId, line.currency],
      );
      ledgerAccountId = result.rows[0]?.id;
    } else {
      const systemCode: SystemCode = target.systemCode;
      await client.query(
        `INSERT INTO ledger_accounts (user_id, kind, currency, system_code)
         VALUES ($1::uuid, 'SYSTEM', $2::char(3), $3::text)
         ON CONFLICT DO NOTHING`,
        [userId, line.currency, systemCode],
      );
      const result = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ledger_accounts
          WHERE user_id = $1::uuid AND kind = 'SYSTEM'
            AND system_code = $2::text AND currency = $3::char(3)`,
        [userId, systemCode, line.currency],
      );
      ledgerAccountId = result.rows[0]?.id;
    }
    if (ledgerAccountId === undefined) {
      throw new Error('Ledger account could not be resolved for posting');
    }
    cache.set(key, ledgerAccountId);
    return ledgerAccountId;
  }

  private cacheKey(line: ValidatedPostingLine): string {
    const target = line.target;
    if (target.kind === 'ACCOUNT') return `ACCOUNT:${target.accountId}:${line.currency}`;
    if (target.kind === 'CATEGORY') return `CATEGORY:${target.categoryId}:${line.currency}`;
    if (target.kind === 'SYSTEM') return `SYSTEM:${target.systemCode}:${line.currency}`;
    return `LEDGER:${target.ledgerAccountId}:${line.currency}`;
  }
}
