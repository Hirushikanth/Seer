import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  LEDGER_AUDIT_EVENT_TYPES,
  writeLedgerAudit,
} from '../../audit/index.js';
import {
  CLOCK,
  currentMonth,
  localToday,
  toMoneyFieldError,
  validatePositiveMoney,
  type Clock,
} from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import { DATABASE_POOLS, type SharedDatabase } from '../../db/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import { RatesService } from '../rates/rates.service.js';
import { toRateDto, type RateRow } from '../rates/rates.types.js';
import type {
  Budget,
  BudgetList,
  BudgetRow,
  BudgetState,
  BudgetUser,
  ProgressRow,
  ProgressUncoveredRow,
  Valuation,
} from './budgets.types.js';
import {
  formatDecimalScale,
  isUuid,
  limitConversionValuation,
  parseBudgetCreateBody,
  parseBudgetListQuery,
  parseBudgetUpdateBody,
  validationFailed,
} from './budgets.validation.js';

const SELECT_BUDGET_COLUMNS = `
  b.id::text AS id,
  b.category_id::text AS category_id,
  b.month::text AS month,
  b.limit_amount::text AS limit_amount,
  b.currency::text AS currency,
  cur.decimal_places AS decimal_places`;

interface BudgetDbRow {
  id: string;
  category_id: string | null;
  month: string;
  limit_amount: string;
  currency: string;
  decimal_places: number;
}

interface CurrencyRow {
  code: string;
  decimal_places: number;
}

function toBudgetRow(row: BudgetDbRow): BudgetRow {
  return {
    id: row.id,
    categoryId: row.category_id,
    month: row.month,
    limitAmount: row.limit_amount,
    currency: row.currency,
    decimalPlaces: row.decimal_places,
  };
}

// Budget progress (docs/planning/04-Database-Design.md section 6 "Budget progress",
// docs/planning/07-API-Contract.md section 7 "Budgets", PRD BUD-2/BUD-3):
// - Net expense is the sum of posted EXPENSE-category postings in the month (expenses positive,
//   refunds and reversals negative), optionally restricted to the category subtree.
// - Grouped by (currency, effective_date); each day's currency total converts to the budget
//   currency at the most recent rate on or before that effective date (own manual rate wins a
//   same-date tie).
// - Unrounded converted totals are summed and rounded half-up exactly once at the end. Days
//   without a rate are summarized per currency in `uncovered` and never converted.
// - `ratesUsed` lists the distinct rate rows actually applied to non-zero daily spending totals.
// - `percentUsed` and `state` come from the unrounded converted total; negative net spending
//   shows 0% and OK.
const PROGRESS_SQL = `
WITH RECURSIVE params AS (
  SELECT $1::uuid AS user_id,
         $2::uuid AS category_id,
         $3::date AS month_start,
         $4::char(3) AS budget_currency,
         $5::int AS budget_dp,
         $6::numeric AS limit_amount
),
tree AS (
  SELECT c.id
  FROM categories c
  CROSS JOIN params pr
  WHERE c.id = pr.category_id AND c.user_id = pr.user_id
  UNION
  SELECT child.id
  FROM categories child
  JOIN tree ON child.parent_id = tree.id
  CROSS JOIN params pr
  WHERE child.user_id = pr.user_id
),
daily AS (
  SELECT p.currency, t.effective_date, SUM(p.amount) AS net_expense
  FROM postings p
  JOIN transactions t ON t.id = p.transaction_id AND t.user_id = p.user_id
  JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
  JOIN categories c ON c.id = l.category_id AND c.user_id = p.user_id
  CROSS JOIN params pr
  WHERE p.user_id = pr.user_id
    AND t.status = 'POSTED'
    AND c.kind = 'EXPENSE'
    AND t.effective_date >= pr.month_start
    AND t.effective_date < (pr.month_start + interval '1 month')
    AND (pr.category_id IS NULL OR l.category_id IN (SELECT id FROM tree))
  GROUP BY p.currency, t.effective_date
),
with_rate AS (
  SELECT d.currency,
         d.effective_date,
         d.net_expense,
         CASE
           WHEN d.currency = pr.budget_currency THEN 1::numeric
           ELSE r.rate
         END AS applied_rate,
         CASE
           WHEN d.currency = pr.budget_currency THEN NULL
           ELSE r.id
         END AS rate_id,
         CASE
           WHEN d.currency = pr.budget_currency THEN NULL
           ELSE r.base
         END AS rate_base,
         CASE
           WHEN d.currency = pr.budget_currency THEN NULL
           ELSE r.quote
         END AS rate_quote,
         CASE
           WHEN d.currency = pr.budget_currency THEN NULL
           ELSE r.rate_date
         END AS rate_date,
         CASE
           WHEN d.currency = pr.budget_currency THEN NULL
           ELSE r.rate
         END AS rate_value,
         CASE
           WHEN d.currency = pr.budget_currency THEN NULL
           ELSE r.source
         END AS rate_source
  FROM daily d
  CROSS JOIN params pr
  LEFT JOIN LATERAL (
    SELECT er.id, er.base, er.quote, er.rate, er.rate_date, er.source
    FROM exchange_rates er
    WHERE er.base = d.currency
      AND er.quote = pr.budget_currency
      AND er.rate_date <= d.effective_date
      AND (er.user_id = pr.user_id OR er.user_id IS NULL)
    ORDER BY er.rate_date DESC, (er.user_id IS NOT NULL) DESC, er.fetched_at DESC
    LIMIT 1
  ) r ON d.currency <> pr.budget_currency
),
totals AS (
  SELECT COALESCE(
           SUM(CASE WHEN applied_rate IS NOT NULL THEN net_expense * applied_rate ELSE 0 END),
           0
         ) AS total_unrounded
  FROM with_rate
),
uncovered AS (
  SELECT w.currency, cur.decimal_places AS dp, SUM(w.net_expense) AS amount
  FROM with_rate w
  JOIN currencies cur ON cur.code = w.currency
  WHERE w.applied_rate IS NULL
  GROUP BY w.currency, cur.decimal_places
  HAVING SUM(w.net_expense) <> 0
),
used_rates AS (
  SELECT DISTINCT w.rate_id, w.rate_base, w.rate_quote, w.rate_date,
                  w.rate_value, w.rate_source
  FROM with_rate w
  WHERE w.rate_id IS NOT NULL AND w.net_expense <> 0
)
SELECT t.total_unrounded::text AS total_unrounded,
       round(t.total_unrounded, pr.budget_dp)::text AS spent_raw,
       CASE
         WHEN t.total_unrounded <= 0 THEN '0'
         ELSE trim_scale(round(t.total_unrounded * 100 / pr.limit_amount, 2))::text
       END AS percent_used,
       CASE
         WHEN t.total_unrounded <= 0 THEN 'OK'
         WHEN t.total_unrounded >= pr.limit_amount THEN 'OVER'
         WHEN t.total_unrounded * 5 >= pr.limit_amount * 4 THEN 'NEAR'
         ELSE 'OK'
       END AS state,
       COALESCE(
         (SELECT json_agg(
                   json_build_object('currency', u.currency, 'amount', round(u.amount, u.dp)::text, 'dp', u.dp)
                   ORDER BY u.currency
                 )
            FROM uncovered u),
         '[]'::json
       ) AS uncovered,
       COALESCE(
         (SELECT json_agg(
                   json_build_object(
                     'id', u.rate_id::text,
                     'base', u.rate_base::text,
                     'quote', u.rate_quote::text,
                     'rate_date', to_char(u.rate_date, 'YYYY-MM-DD'),
                     'rate', u.rate_value::text,
                     'source', u.rate_source
                   )
                   ORDER BY u.rate_id
                 )
            FROM used_rates u),
         '[]'::json
       ) AS used_rates
FROM totals t
CROSS JOIN params pr`;

@Injectable()
export class BudgetsService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(DATABASE_POOLS) private readonly db: SharedDatabase,
    private readonly rates: RatesService,
  ) {}

  async list(user: BudgetUser, query: unknown): Promise<BudgetList> {
    const parsed = parseBudgetListQuery(query);
    const month = parsed.month ?? currentMonth(user.timeZone, this.clock());
    return this.db.withUserTx(user.userId, async (client) => {
      const rows = await this.fetchBudgetsForMonth(client, user.userId, month);
      const items: Budget[] = [];
      for (const row of rows) {
        items.push(await this.toBudgetDto(client, user, row));
      }
      return { items };
    });
  }

  async create(
    context: IdempotencyRequestContext,
    user: BudgetUser,
    requestId: string,
    body: unknown,
  ): Promise<Budget> {
    const parsed = parseBudgetCreateBody(body);
    return this.db.withUserTx(user.userId, async (client) => {
      const currency = parsed.currency ?? user.reportingCurrency;
      const currencyRow = await this.loadCurrency(client, currency);
      if (!currencyRow) {
        throw validationFailed([
          {
            path: 'currency',
            code: 'UNSUPPORTED_CURRENCY',
            message: 'Choose a supported currency.',
          },
        ]);
      }
      const limitResult = validatePositiveMoney(
        parsed.limit,
        currencyRow.decimal_places,
        currencyRow.code,
      );
      if (!limitResult.ok) {
        throw validationFailed([toMoneyFieldError('limit', limitResult)]);
      }

      const inserted = await client.query<BudgetDbRow>(
        `INSERT INTO budgets (user_id, category_id, month, limit_amount, currency)
         VALUES ($1::uuid, $2::uuid, $3::date, $4::numeric, $5::char(3))
         RETURNING id::text AS id, category_id::text AS category_id, month::text AS month,
                   limit_amount::text AS limit_amount, currency::text AS currency,
                   $6::int AS decimal_places`,
        [
          user.userId,
          parsed.categoryId,
          parsed.month,
          limitResult.value,
          currencyRow.code,
          currencyRow.decimal_places,
        ],
      );
      const insertedRow = inserted.rows[0];
      if (!insertedRow) throw new Error('budget insert returned no row');
      const row = toBudgetRow(insertedRow);

      const budget = await this.toBudgetDto(client, user, row);
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.BUDGET_CREATE,
        actorId: user.userId,
        targetId: budget.id,
        requestId,
        metadata: { scope: context.scope },
      });
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: budget,
        resourceId: budget.id,
      });
      return budget;
    });
  }

  async update(
    context: IdempotencyRequestContext,
    user: BudgetUser,
    requestId: string,
    rawId: string,
    body: unknown,
  ): Promise<Budget> {
    if (!isUuid(rawId)) throw SeerError.fromCode('NOT_FOUND');
    const parsed = parseBudgetUpdateBody(body);
    const userId = user.userId;
    return this.db.withUserTx(userId, async (client) => {
      const existingResult = await client.query<BudgetDbRow>(
        `SELECT ${SELECT_BUDGET_COLUMNS}
         FROM budgets b
         JOIN currencies cur ON cur.code = b.currency
         WHERE b.user_id = $1::uuid AND b.id = $2::uuid
         FOR UPDATE OF b`,
        [userId, rawId],
      );
      const existingDbRow = existingResult.rows[0];
      if (!existingDbRow) throw SeerError.fromCode('NOT_FOUND');
      const existing = toBudgetRow(existingDbRow);

      if (existing.categoryId !== null) {
        const category = await client.query<{ archived_at: Date | null }>(
          `SELECT archived_at FROM categories WHERE user_id = $1::uuid AND id = $2::uuid`,
          [userId, existing.categoryId],
        );
        if (category.rows[0]?.archived_at != null) {
          throw SeerError.fromCode('CATEGORY_ARCHIVED');
        }
      }

      let currency = existing.currency;
      let decimalPlaces = existing.decimalPlaces;
      if (parsed.currency !== undefined && parsed.currency !== existing.currency) {
        const currencyRow = await this.loadCurrency(client, parsed.currency);
        if (!currencyRow) {
          throw validationFailed([
            {
              path: 'currency',
              code: 'UNSUPPORTED_CURRENCY',
              message: 'Choose a supported currency.',
            },
          ]);
        }
        currency = currencyRow.code;
        decimalPlaces = currencyRow.decimal_places;
      }

      const effectiveLimit = parsed.limit ?? existing.limitAmount;
      const limitResult = validatePositiveMoney(effectiveLimit, decimalPlaces, currency);
      if (!limitResult.ok) {
        throw validationFailed([toMoneyFieldError('limit', limitResult)]);
      }

      const updated = await client.query<BudgetDbRow>(
        `UPDATE budgets
            SET limit_amount = $3::numeric, currency = $4::char(3)
          WHERE user_id = $1::uuid AND id = $2::uuid
          RETURNING id::text AS id, category_id::text AS category_id, month::text AS month,
                    limit_amount::text AS limit_amount, currency::text AS currency,
                    $5::int AS decimal_places`,
        [userId, rawId, limitResult.value, currency, decimalPlaces],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw SeerError.fromCode('NOT_FOUND');
      const row = toBudgetRow(updatedRow);

      const budget = await this.toBudgetDto(client, user, row);
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.BUDGET_UPDATE,
        actorId: userId,
        targetId: budget.id,
        requestId,
        metadata: { scope: context.scope },
      });
      await recordIdempotencySuccess(client, context, {
        status: 200,
        body: budget,
        resourceId: budget.id,
      });
      return budget;
    });
  }

  async remove(
    context: IdempotencyRequestContext,
    userId: string,
    requestId: string,
    rawId: string,
  ): Promise<void> {
    if (!isUuid(rawId)) throw SeerError.fromCode('NOT_FOUND');
    await this.db.withUserTx(userId, async (client) => {
      const deleted = await client.query<{ id: string }>(
        `DELETE FROM budgets WHERE user_id = $1::uuid AND id = $2::uuid RETURNING id::text AS id`,
        [userId, rawId],
      );
      if (deleted.rows.length === 0) throw SeerError.fromCode('NOT_FOUND');
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.BUDGET_DELETE,
        actorId: userId,
        targetId: rawId,
        requestId,
        metadata: { scope: context.scope },
      });
      await recordIdempotencySuccess(client, context, { status: 204, resourceId: rawId });
    });
  }

  private async loadCurrency(client: PoolClient, code: string): Promise<CurrencyRow | null> {
    const result = await client.query<CurrencyRow>(
      `SELECT code::text AS code, decimal_places FROM currencies WHERE code = $1::char(3)`,
      [code],
    );
    return result.rows[0] ?? null;
  }

  private async fetchBudgetsForMonth(
    client: PoolClient,
    userId: string,
    month: string,
  ): Promise<BudgetRow[]> {
    const result = await client.query<BudgetDbRow>(
      `SELECT ${SELECT_BUDGET_COLUMNS}
       FROM budgets b
       JOIN currencies cur ON cur.code = b.currency
       WHERE b.user_id = $1::uuid AND b.month = $2::date
       ORDER BY (b.category_id IS NOT NULL), b.category_id, b.id`,
      [userId, month],
    );
    return result.rows.map(toBudgetRow);
  }

  private async toBudgetDto(
    client: PoolClient,
    user: BudgetUser,
    row: BudgetRow,
  ): Promise<Budget> {
    const progressResult = await client.query<ProgressRow>(PROGRESS_SQL, [
      user.userId,
      row.categoryId,
      row.month,
      row.currency,
      row.decimalPlaces,
      row.limitAmount,
    ]);
    const progress = progressResult.rows[0];
    if (!progress) throw new Error('budget progress query returned no row');
    const uncoveredRows: ProgressUncoveredRow[] =
      typeof progress.uncovered === 'string'
        ? (JSON.parse(progress.uncovered) as ProgressUncoveredRow[])
        : progress.uncovered;
    const usedRateRows: RateRow[] =
      typeof progress.used_rates === 'string'
        ? (JSON.parse(progress.used_rates) as RateRow[])
        : progress.used_rates;
    const state: BudgetState = progress.state;
    const limitConversion = await this.buildLimitConversion(client, user, row);
    return {
      id: row.id,
      month: row.month,
      categoryId: row.categoryId,
      limit: formatDecimalScale(row.limitAmount, row.decimalPlaces),
      currency: row.currency,
      limitConversion,
      spent: formatDecimalScale(progress.spent_raw, row.decimalPlaces),
      percentUsed: progress.percent_used,
      state,
      uncovered: uncoveredRows.map((item) => ({
        currency: item.currency,
        amount: formatDecimalScale(item.amount, item.dp),
      })),
      ratesUsed: usedRateRows.map((rate) => toRateDto(rate)),
    };
  }

  // FX-8: when the budget currency differs from the reporting currency, convert the stored
  // limit at the latest available rate (manual wins same-date ties) with its date and source.
  // Same-currency budgets and pairs without any rate on or before the user's local today are null.
  private async buildLimitConversion(
    client: PoolClient,
    user: BudgetUser,
    row: BudgetRow,
  ): Promise<Valuation | null> {
    if (row.currency === user.reportingCurrency) return null;
    const today = localToday(user.timeZone, this.clock());
    const rateRow = await this.rates.findApplicableRate(
      client,
      user.userId,
      row.currency,
      user.reportingCurrency,
      today,
    );
    if (rateRow === null) return null;
    const reportingCurrency = await this.loadCurrency(client, user.reportingCurrency);
    if (reportingCurrency === null) throw new Error('reporting currency missing');
    return limitConversionValuation({
      limitAmount: row.limitAmount,
      budgetCurrency: row.currency,
      reportingCurrency: user.reportingCurrency,
      reportingDecimalPlaces: reportingCurrency.decimal_places,
      rate: rateRow,
    });
  }
}
