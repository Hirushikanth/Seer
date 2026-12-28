// HTTP-facing transaction service: parse/validate requests, run the posting engine in one
// app_user transaction, write the audit event in that transaction, and record the idempotency
// success as the last SQL statement.
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  LEDGER_AUDIT_EVENT_TYPES,
  writeLedgerAudit,
  type AuditMetadata,
} from '../../audit/index.js';
import { SeerError } from '../../common/errors/index.js';
import { applyMoneySign } from '../../common/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import { EntryValidator, parseCorrectionRequest, parseEntryInput } from './entry-validation.js';
import {
  encodeHistoryCursor,
  escapeLikeLiteral,
  parseHistorySearchQuery,
  validateHistoryAmounts,
} from './history-search.js';
import { LedgerDatabase } from './ledger-database.js';
import { PostingEngine } from './posting-engine.js';
import { loadTransactionDto } from './transaction-dto.js';
import type {
  CorrectionResultDto,
  LedgerRequestMeta,
  TransactionDto,
  TransactionListDto,
  TxnType,
  ValidatedPostingInput,
} from './transactions.types.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LockedTransactionRow {
  id: string;
  type: TxnType;
  status: 'DRAFT' | 'POSTED';
  effective_date: string;
  fx_rate: string | null;
  fx_rate_date: string | null;
  fx_rate_source: string | null;
}

interface OriginalPostingRow {
  ledger_account_id: string;
  currency: string;
  amount: string;
}

@Injectable()
export class TransactionsService {
  constructor(
    private readonly db: LedgerDatabase,
    private readonly validator: EntryValidator,
    private readonly engine: PostingEngine,
  ) {}

  async create(
    context: IdempotencyRequestContext,
    body: unknown,
    meta: LedgerRequestMeta,
  ): Promise<TransactionDto> {
    const parsed = parseEntryInput(body);
    return this.db.withUserTx(context.userId, async (client) => {
      const validated = await this.validator.validateParsedEntry(client, context.userId, parsed);
      const posted = await this.engine.postValidatedEntry(client, context.userId, validated);
      const dto = await loadTransactionDto(client, context.userId, posted.id);
      const isRefund = validated.type === 'REFUND';
      const metadata: AuditMetadata = isRefund
        ? {
            scope: context.scope,
            reason_code:
              validated.originalTransactionId !== null ? 'LINKED_REFUND' : 'UNLINKED_REFUND',
            result_code: 'POSTED',
          }
        : { scope: context.scope, result_code: 'POSTED' };
      await writeLedgerAudit(client, {
        event: isRefund
          ? LEDGER_AUDIT_EVENT_TYPES.TRANSACTION_REFUND
          : LEDGER_AUDIT_EVENT_TYPES.TRANSACTION_POST,
        actorId: context.userId,
        targetId: posted.id,
        requestId: meta.requestId,
        addressHash: meta.addressHash,
        metadata,
      });
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: dto as unknown as Record<string, unknown>,
        resourceId: posted.id,
      });
      return dto;
    });
  }

  async get(userId: string, transactionId: string): Promise<TransactionDto> {
    if (!UUID_PATTERN.test(transactionId)) throw SeerError.fromCode('NOT_FOUND');
    return this.db.withUserTx(userId, (client) =>
      loadTransactionDto(client, userId, transactionId),
    );
  }

  // GET /transactions — posted history search (contract section 8 "History search").
  async list(userId: string, timeZone: string, query: unknown): Promise<TransactionListDto> {
    const parsed = parseHistorySearchQuery(query, timeZone);
    return this.db.withUserTx(userId, async (client) => {
      const amounts = await validateHistoryAmounts(client, parsed);

      if (parsed.accountId !== null) {
        const owned = await client.query(
          'SELECT 1 FROM accounts WHERE user_id = $1::uuid AND id = $2::uuid',
          [userId, parsed.accountId],
        );
        if ((owned.rowCount ?? 0) === 0) throw SeerError.fromCode('NOT_FOUND');
      }
      if (parsed.categoryId !== null) {
        const owned = await client.query(
          'SELECT 1 FROM categories WHERE user_id = $1::uuid AND id = $2::uuid',
          [userId, parsed.categoryId],
        );
        if ((owned.rowCount ?? 0) === 0) throw SeerError.fromCode('NOT_FOUND');
      }
      if (parsed.tagId !== null) {
        const owned = await client.query(
          'SELECT 1 FROM tags WHERE user_id = $1::uuid AND id = $2::uuid',
          [userId, parsed.tagId],
        );
        if ((owned.rowCount ?? 0) === 0) throw SeerError.fromCode('NOT_FOUND');
      }

      const params: unknown[] = [userId];
      const addParam = (value: unknown): string => {
        params.push(value);
        return `$${String(params.length)}`;
      };
      let cte = '';
      if (parsed.categoryId !== null) {
        const categoryParam = addParam(parsed.categoryId);
        cte = `WITH RECURSIVE category_tree AS (
          SELECT c.id FROM categories c
           WHERE c.user_id = $1::uuid AND c.id = ${categoryParam}::uuid
          UNION ALL
          SELECT child.id FROM categories child
            JOIN category_tree ct ON child.parent_id = ct.id
           WHERE child.user_id = $1::uuid
        )`;
      }
      let where = `t.user_id = $1::uuid AND t.status = 'POSTED'`;
      if (parsed.from !== null) {
        where += ` AND t.effective_date >= ${addParam(parsed.from)}::date`;
      }
      if (parsed.to !== null) {
        where += ` AND t.effective_date <= ${addParam(parsed.to)}::date`;
      }
      if (parsed.type !== null) {
        where += ` AND t.type = ${addParam(parsed.type)}`;
      }
      if (parsed.accountId !== null) {
        const accountParam = addParam(parsed.accountId);
        where += ` AND EXISTS (
          SELECT 1 FROM postings p
            JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
           WHERE p.user_id = t.user_id AND p.transaction_id = t.id
             AND l.kind = 'ACCOUNT' AND l.account_id = ${accountParam}::uuid
        )`;
      }
      if (parsed.categoryId !== null) {
        where += ` AND EXISTS (
          SELECT 1 FROM postings p
            JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
           WHERE p.user_id = t.user_id AND p.transaction_id = t.id
             AND l.kind = 'CATEGORY' AND l.category_id IN (SELECT id FROM category_tree)
        )`;
      }
      if (parsed.tagId !== null) {
        const tagParam = addParam(parsed.tagId);
        where += ` AND EXISTS (
          SELECT 1 FROM transaction_tags tt
           WHERE tt.user_id = t.user_id AND tt.transaction_id = t.id
             AND tt.tag_id = ${tagParam}::uuid
        )`;
      }
      if (parsed.currency !== null) {
        const currencyParam = addParam(parsed.currency);
        let amountClause = '';
        if (amounts.minAmount !== null) {
          amountClause += ` AND abs(p.amount) >= ${addParam(amounts.minAmount)}::numeric`;
        }
        if (amounts.maxAmount !== null) {
          amountClause += ` AND abs(p.amount) <= ${addParam(amounts.maxAmount)}::numeric`;
        }
        where += ` AND EXISTS (
          SELECT 1 FROM postings p
            JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
           WHERE p.user_id = t.user_id AND p.transaction_id = t.id
             AND l.kind = 'ACCOUNT' AND p.currency = ${currencyParam}::char(3)${amountClause}
        )`;
      }
      if (parsed.q !== null) {
        const qParam = addParam(`%${escapeLikeLiteral(parsed.q)}%`);
        where += ` AND (
          t.payee ILIKE ${qParam} ESCAPE '\\'
          OR t.notes ILIKE ${qParam} ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM postings p
              JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
              JOIN categories c ON c.id = l.category_id AND c.user_id = l.user_id
             WHERE p.user_id = t.user_id AND p.transaction_id = t.id
               AND l.kind = 'CATEGORY' AND c.name ILIKE ${qParam} ESCAPE '\\'
          )
          OR EXISTS (
            SELECT 1 FROM transaction_tags tt
              JOIN tags tg ON tg.id = tt.tag_id AND tg.user_id = tt.user_id
             WHERE tt.user_id = t.user_id AND tt.transaction_id = t.id
               AND tg.name ILIKE ${qParam} ESCAPE '\\'
          )
        )`;
      }
      if (parsed.cursor !== null) {
        const cursor = parsed.cursor;
        const dateParam = addParam(cursor.date);
        const postedParam = addParam(cursor.postedAtMicros);
        const idParam = addParam(cursor.id);
        where += ` AND (t.effective_date, t.posted_at, t.id) < (${dateParam}::date, ${postedParam}::timestamptz, ${idParam}::uuid)`;
      }
      const limitParam = addParam(parsed.limit + 1);
      const result = await client.query<{
        id: string;
        effective_date: string;
        posted_at_cursor: string;
      }>(
        `${cte}
         SELECT t.id::text AS id, t.effective_date::text AS effective_date,
                to_char(t.posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS posted_at_cursor
           FROM transactions t
          WHERE ${where}
          ORDER BY t.effective_date DESC, t.posted_at DESC, t.id DESC
          LIMIT ${limitParam}`,
        params,
      );
      const hasMore = result.rows.length > parsed.limit;
      const pageRows = result.rows.slice(0, parsed.limit);
      const items: TransactionDto[] = [];
      for (const row of pageRows) {
        items.push(await loadTransactionDto(client, userId, row.id));
      }
      const last = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && last !== undefined
          ? encodeHistoryCursor({
              date: last.effective_date,
              postedAtMicros: last.posted_at_cursor,
              id: last.id,
            })
          : null;
      return { items, nextCursor };
    });
  }

  async reverse(
    context: IdempotencyRequestContext,
    transactionId: string,
    meta: LedgerRequestMeta,
  ): Promise<TransactionDto> {
    if (!UUID_PATTERN.test(transactionId)) throw SeerError.fromCode('NOT_FOUND');
    return this.db.withUserTx(context.userId, async (client) => {
      const original = await this.lockOriginal(client, context.userId, transactionId);
      if (
        original.status !== 'POSTED' ||
        original.type === 'REVERSAL' ||
        original.type === 'OPENING_BALANCE'
      ) {
        throw SeerError.fromCode('REVERSAL_ORIGINAL_INVALID');
      }
      if (await this.hasPostedReversal(client, context.userId, original.id)) {
        throw SeerError.fromCode('ALREADY_REVERSED');
      }
      if (await this.hasUnreversedLinkedRefunds(client, context.userId, original.id)) {
        throw SeerError.fromCode('LINKED_REFUNDS_EXIST');
      }
      const input = await this.buildReversalInput(client, context.userId, original, {
        correction: null,
      });
      const posted = await this.engine.postValidatedEntry(client, context.userId, input);
      const dto = await loadTransactionDto(client, context.userId, posted.id);
      await writeLedgerAudit(client, {
        // The audit catalogue has no ledger.transaction.reverse action; reversals are recorded
        // with the closest registered action (ledger.transaction.post) and a distinguishing
        // allow-listed metadata scope/reason_code.
        event: LEDGER_AUDIT_EVENT_TYPES.TRANSACTION_POST,
        actorId: context.userId,
        targetId: posted.id,
        requestId: meta.requestId,
        addressHash: meta.addressHash,
        metadata: {
          scope: context.scope,
          reason_code: 'REVERSAL',
          result_code: 'POSTED',
        },
      });
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: dto as unknown as Record<string, unknown>,
        resourceId: posted.id,
      });
      return dto;
    });
  }

  async correct(
    context: IdempotencyRequestContext,
    transactionId: string,
    body: unknown,
    meta: LedgerRequestMeta,
  ): Promise<CorrectionResultDto> {
    if (!UUID_PATTERN.test(transactionId)) throw SeerError.fromCode('NOT_FOUND');
    const parsedCorrection = parseCorrectionRequest(body);
    return this.db.withUserTx(context.userId, async (client) => {
      const original = await this.lockOriginal(client, context.userId, transactionId);
      if (
        original.status !== 'POSTED' ||
        original.type === 'REVERSAL' ||
        original.type === 'OPENING_BALANCE'
      ) {
        throw SeerError.fromCode('CORRECTION_ORIGINAL_INVALID');
      }
      if (parsedCorrection.replacement.type !== original.type) {
        throw SeerError.fromCode('CORRECTION_TYPE_MISMATCH');
      }
      if (await this.hasPostedReversal(client, context.userId, original.id)) {
        throw SeerError.fromCode('ALREADY_REVERSED');
      }
      if (await this.hasUnreversedLinkedRefunds(client, context.userId, original.id)) {
        throw SeerError.fromCode('LINKED_REFUNDS_EXIST');
      }

      const correctionId = randomUUID();
      const reversalId = randomUUID();
      const replacementId = randomUUID();
      await client.query(
        `INSERT INTO corrections
           (id, user_id, original_transaction_id, reversal_transaction_id,
            replacement_transaction_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)`,
        [correctionId, context.userId, original.id, reversalId, replacementId],
      );

      const reversalInput = await this.buildReversalInput(client, context.userId, original, {
        id: reversalId,
        correction: { id: correctionId, role: 'REVERSAL' },
      });
      await this.engine.postValidatedEntry(client, context.userId, reversalInput);

      // Validate and post the replacement after the reversal so refund-cap checks see the
      // original refund as reversed inside this same transaction.
      const validatedReplacement = await this.validator.validateParsedEntry(
        client,
        context.userId,
        parsedCorrection.replacement,
        { pathPrefix: 'replacement' },
      );
      await this.engine.postValidatedEntry(client, context.userId, {
        ...validatedReplacement,
        id: replacementId,
        correction: { id: correctionId, role: 'REPLACEMENT' },
      });

      const reversalDto = await loadTransactionDto(client, context.userId, reversalId);
      const replacementDto = await loadTransactionDto(client, context.userId, replacementId);
      const response: CorrectionResultDto = {
        correctionId,
        reversal: reversalDto,
        replacement: replacementDto,
      };
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.TRANSACTION_CORRECT,
        actorId: context.userId,
        targetId: replacementId,
        requestId: meta.requestId,
        addressHash: meta.addressHash,
        metadata: {
          scope: context.scope,
          reason_code: 'CORRECTION',
          result_code: 'POSTED',
        },
      });
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: response as unknown as Record<string, unknown>,
        resourceId: correctionId,
      });
      return response;
    });
  }

  private async lockOriginal(
    client: PoolClient,
    userId: string,
    transactionId: string,
  ): Promise<LockedTransactionRow> {
    const result = await client.query<LockedTransactionRow>(
      `SELECT id::text AS id, type, status, effective_date::text AS effective_date,
              fx_rate::text AS fx_rate, fx_rate_date::text AS fx_rate_date, fx_rate_source
         FROM transactions
        WHERE user_id = $1::uuid AND id = $2::uuid
        FOR UPDATE`,
      [userId, transactionId],
    );
    const row = result.rows[0];
    if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
    return row;
  }

  private async hasPostedReversal(
    client: PoolClient,
    userId: string,
    originalId: string,
  ): Promise<boolean> {
    const result = await client.query<{ one: number }>(
      `SELECT 1 AS one FROM transactions
        WHERE user_id = $1::uuid AND original_transaction_id = $2::uuid
          AND type = 'REVERSAL' AND status = 'POSTED'
        LIMIT 1`,
      [userId, originalId],
    );
    return result.rows.length > 0;
  }

  private async hasUnreversedLinkedRefunds(
    client: PoolClient,
    userId: string,
    originalId: string,
  ): Promise<boolean> {
    const result = await client.query<{ one: number }>(
      `SELECT 1 AS one FROM transactions r
        WHERE r.user_id = $1::uuid AND r.original_transaction_id = $2::uuid
          AND r.type = 'REFUND' AND r.status = 'POSTED'
          AND NOT EXISTS (
            SELECT 1 FROM transactions rr
             WHERE rr.user_id = r.user_id AND rr.original_transaction_id = r.id
               AND rr.type = 'REVERSAL' AND rr.status = 'POSTED'
          )
        LIMIT 1`,
      [userId, originalId],
    );
    return result.rows.length > 0;
  }

  private async buildReversalInput(
    client: PoolClient,
    userId: string,
    original: LockedTransactionRow,
    options: {
      readonly id?: string;
      readonly correction: { readonly id: string; readonly role: 'REVERSAL' | 'REPLACEMENT' } | null;
    },
  ): Promise<ValidatedPostingInput> {
    const postingsResult = await client.query<OriginalPostingRow>(
      `SELECT p.ledger_account_id::text AS ledger_account_id,
              p.currency::text AS currency, p.amount::text AS amount
         FROM postings p
        WHERE p.user_id = $1::uuid AND p.transaction_id = $2::uuid
        ORDER BY p.id`,
      [userId, original.id],
    );
    const fx =
      original.fx_rate !== null &&
      original.fx_rate_date !== null &&
      original.fx_rate_source !== null
        ? {
            rate: original.fx_rate,
            rateDate: original.fx_rate_date,
            source: original.fx_rate_source,
          }
        : null;
    return {
      id: options.id,
      type: 'REVERSAL',
      effectiveDate: original.effective_date,
      payee: null,
      notes: null,
      tagIds: [],
      originalTransactionId: original.id,
      fx,
      postings: postingsResult.rows.map((posting) => ({
        target: { kind: 'LEDGER', ledgerAccountId: posting.ledger_account_id },
        currency: posting.currency.trim(),
        amount: applyMoneySign(posting.amount, -1),
      })),
      correction: options.correction,
    };
  }
}
