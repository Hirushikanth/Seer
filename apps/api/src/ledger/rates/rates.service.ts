import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  insertAuditEvent,
  LEDGER_AUDIT_EVENT_TYPES,
} from '../../audit/index.js';
import { SeerError, type ErrorField } from '../../common/errors/index.js';
import type { QueryExecutor } from '../../db/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import { ManualRateLimitService } from './manual-rate-limit.js';
import { RatesDatabase } from './rates.database.js';
import { toRateDto, type Rate, type RateList, type RateRow } from './rates.types.js';
import {
  parseRateCreateBody,
  parseRateId,
  parseRateLookupQuery,
  validationFailed,
} from './rates.validation.js';

const RATE_COLUMNS = `
  id::text AS id,
  base::text AS base,
  quote::text AS quote,
  rate_date::text AS rate_date,
  rate::text AS rate,
  source`;

// Rate lookup rule (docs/planning/07-API-Contract.md section 7 "Rates",
// docs/planning/06-Implementation-Plan.md M4, docs/planning/04-Database-Design.md section 6):
// most recent rate_date on or before the requested date, the user's own manual rate winning a
// same-date tie over fetched/global rates, never a later date. RLS restricts reading to the
// user's own manual rates plus global rows; the explicit user_id predicate is defense in depth.
// No inverse-pair fallback and no rate invention: absence yields 404 RATE_NOT_FOUND.
const LOOKUP_RATE_SQL = `
SELECT ${RATE_COLUMNS}
FROM exchange_rates
WHERE base = $1::char(3)
  AND quote = $2::char(3)
  AND rate_date <= $3::date
  AND (user_id = $4::uuid OR user_id IS NULL)
ORDER BY rate_date DESC, (user_id IS NOT NULL) DESC, fetched_at DESC
LIMIT 1`;

@Injectable()
export class RatesService {
  constructor(
    private readonly db: RatesDatabase,
    private readonly limit: ManualRateLimitService,
  ) {}

  // GET /rates?base&quote&date
  async lookupRate(userId: string, query: unknown): Promise<Rate> {
    const parsed = parseRateLookupQuery(query);
    return this.db.withUserTx(userId, async (client) => {
      await this.assertSupportedPair(client, parsed.base, parsed.quote);
      const row = await this.findApplicableRate(
        client,
        userId,
        parsed.base,
        parsed.quote,
        parsed.date,
      );
      if (!row) throw SeerError.fromCode('RATE_NOT_FOUND');
      return toRateDto(row);
    });
  }

  // Reusable rate lookup for later milestones (provider work, reports, budget conversions):
  // callers pass an open app_user transaction client whose app.user_id is already set.
  async findApplicableRate(
    client: QueryExecutor,
    userId: string,
    base: string,
    quote: string,
    date: string,
  ): Promise<RateRow | null> {
    const result = await client.query<RateRow>(LOOKUP_RATE_SQL, [base, quote, date, userId]);
    return result.rows[0] ?? null;
  }

  // GET /rates/manual — only the caller's own manual rates (whole list, newest date first).
  async listManual(userId: string): Promise<RateList> {
    return this.db.withUserTx(userId, async (client) => {
      const result = await client.query<RateRow>(
        `SELECT ${RATE_COLUMNS}
         FROM exchange_rates
         WHERE user_id = $1::uuid AND source = 'MANUAL'
         ORDER BY rate_date DESC, id DESC`,
        [userId],
      );
      return { items: result.rows.map(toRateDto) };
    });
  }

  // POST /rates/manual (idempotent scope rates.manual.create)
  async createManual(
    context: IdempotencyRequestContext,
    userId: string,
    requestId: string,
    body: unknown,
  ): Promise<Rate> {
    await this.limit.consumeWrite(userId);
    const parsed = parseRateCreateBody(body);
    return this.db.withUserTx(userId, async (client) => {
      await this.assertSupportedPair(client, parsed.base, parsed.quote);
      const inserted = await client.query<RateRow>(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES ($1::uuid, $2::char(3), $3::char(3), $4::date, $5::numeric, 'MANUAL')
         RETURNING ${RATE_COLUMNS}`,
        [userId, parsed.base, parsed.quote, parsed.date, parsed.rate],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('exchange rate insert returned no row');
      const rate = toRateDto(row);

      // audit_events.target_id is uuid while exchange_rates.id is bigint, and the ledger audit
      // helper rejects non-UUID targets, so manual-rate audit rows record the registered event
      // pair with a null target id in the same business transaction.
      const event = LEDGER_AUDIT_EVENT_TYPES.RATE_MANUAL_CREATE;
      await insertAuditEvent(client, {
        action: event.action,
        targetType: event.targetType,
        actorId: userId,
        targetId: null,
        outcome: 'SUCCESS',
        requestId,
        metadata: { scope: context.scope },
      });
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: rate,
        resourceId: null,
      });
      return rate;
    });
  }

  // DELETE /rates/manual/{id} (idempotent scope rates.manual.delete). Foreign or missing ids
  // return 404 NOT_FOUND through RLS + the explicit ownership predicate.
  async deleteManual(
    context: IdempotencyRequestContext,
    userId: string,
    requestId: string,
    rawId: string,
  ): Promise<void> {
    await this.limit.consumeWrite(userId);
    const id = parseRateId(rawId);
    if (id === null) throw SeerError.fromCode('NOT_FOUND');
    await this.db.withUserTx(userId, async (client) => {
      const deleted = await client.query<{ id: string }>(
        `DELETE FROM exchange_rates
          WHERE id = $1::bigint AND user_id = $2::uuid AND source = 'MANUAL'
          RETURNING id::text AS id`,
        [id, userId],
      );
      if (deleted.rows.length === 0) throw SeerError.fromCode('NOT_FOUND');

      const event = LEDGER_AUDIT_EVENT_TYPES.RATE_MANUAL_DELETE;
      await insertAuditEvent(client, {
        action: event.action,
        targetType: event.targetType,
        actorId: userId,
        targetId: null,
        outcome: 'SUCCESS',
        requestId,
        metadata: { scope: context.scope },
      });
      await recordIdempotencySuccess(client, context, { status: 204, resourceId: null });
    });
  }

  // Both currencies must exist in the seeded `currencies` reference table (the supported set).
  private async assertSupportedPair(
    client: PoolClient,
    base: string,
    quote: string,
  ): Promise<void> {
    const result = await client.query<{ code: string }>(
      `SELECT code::text AS code FROM currencies WHERE code::text = ANY($1::text[])`,
      [[base, quote]],
    );
    const found = new Set(result.rows.map((row) => row.code));
    const fields: ErrorField[] = [];
    if (!found.has(base)) {
      fields.push({
        path: 'base',
        code: 'UNSUPPORTED_CURRENCY',
        message: 'Choose a supported currency.',
      });
    }
    if (!found.has(quote)) {
      fields.push({
        path: 'quote',
        code: 'UNSUPPORTED_CURRENCY',
        message: 'Choose a supported currency.',
      });
    }
    if (fields.length > 0) throw validationFailed(fields);
  }
}
