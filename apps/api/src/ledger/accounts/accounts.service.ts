import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { LEDGER_AUDIT_EVENT_TYPES, writeLedgerAudit } from '../../audit/index.js';
import {
  compareMoney,
  localToday,
  negateMoney,
  type ErrorField,
} from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import { DatabasePools } from '../../db/index.js';
import {
  recordIdempotencySuccess,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import { nextDueDateForMonth } from './account.dates.js';
import {
  formatMoneyToScale,
  multiplyMoneyByRate,
  normalizeRateString,
  subtractMoneyAtScale,
} from './account.money.js';
import {
  correctOpeningBalance,
  findLiveOpeningBalance,
  loadAccountLedgerId,
  postOpeningBalance,
  reverseOpeningBalance,
} from './account.posting.js';
import {
  SUPPORTED_CURRENCIES,
  type AccountActor,
  type AccountDto,
  type AccountListDto,
  type AccountRow,
  type AccountStatus,
  type AccountWithBalanceRow,
  type CardInfoDto,
  type CurrencyCode,
  type RateRow,
  type ValuationDto,
  type WarningCode,
} from './account.types.js';
import {
  isPlainObject,
  parseAccountCreateBody,
  parseAccountUpdateBody,
  parseAccountsQuery,
  parseOpeningBalanceUpdateBody,
  validationFailed,
} from './account.validation.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACCOUNT_SELECT = `SELECT a.id::text AS id, a.name, a.type, a.currency, a.status,
       a.description, a.withdrawal_fee::text AS withdrawal_fee,
       a.credit_limit::text AS credit_limit, a.due_day,
       COALESCE(b.balance, 0)::text AS balance
  FROM accounts a
  LEFT JOIN LATERAL (
    SELECT SUM(p.amount) AS balance
      FROM ledger_accounts l
      JOIN postings p ON p.ledger_account_id = l.id AND p.user_id = l.user_id
      JOIN transactions t ON t.id = p.transaction_id AND t.user_id = p.user_id
       AND t.status = 'POSTED'
     WHERE l.user_id = a.user_id AND l.account_id = a.id
  ) b ON TRUE`;

const ACCOUNT_ROW_COLUMNS = `id::text AS id, name, type, currency, status, description,
       withdrawal_fee::text AS withdrawal_fee, credit_limit::text AS credit_limit, due_day`;

function assertUuidOrNotFound(id: string): void {
  if (!UUID_PATTERN.test(id)) throw SeerError.fromCode('NOT_FOUND');
}

function isZeroDecimalText(value: string): boolean {
  const unsigned = value.startsWith('-') ? value.slice(1) : value;
  return /^0+(\.0+)?$/.test(unsigned);
}

function candidateCurrency(body: unknown): CurrencyCode | null {
  if (!isPlainObject(body)) return null;
  const raw = body['currency'];
  if (typeof raw !== 'string') return null;
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(raw)
    ? (raw as CurrencyCode)
    : null;
}

interface DtoEnvironment {
  readonly currencies: ReadonlyMap<string, number>;
  readonly reportingCurrency: string;
  readonly today: string;
  readonly rates: ReadonlyMap<string, RateRow>;
}

function decimalPlacesFor(currencies: ReadonlyMap<string, number>, currency: string): number {
  const decimals = currencies.get(currency);
  if (decimals === undefined) throw new Error('currency decimal places missing');
  return decimals;
}

function buildAccountDto(row: AccountWithBalanceRow, env: DtoEnvironment): AccountDto {
  const decimals = decimalPlacesFor(env.currencies, row.currency);
  const reportingDecimals = decimalPlacesFor(env.currencies, env.reportingCurrency);
  const balance = formatMoneyToScale(row.balance, decimals);

  let withdrawalFee: string | null = null;
  if (row.type === 'BANK') {
    withdrawalFee = formatMoneyToScale(row.withdrawal_fee ?? '0', decimals);
  }

  let card: CardInfoDto | null = null;
  let amountOwed: string | null = null;
  let creditLimit: string | null = null;
  if (row.type === 'CARD') {
    amountOwed = negateMoney(balance);
    creditLimit = row.credit_limit === null ? null : formatMoneyToScale(row.credit_limit, decimals);
    const availableCredit =
      creditLimit === null ? null : subtractMoneyAtScale(creditLimit, amountOwed, decimals);
    const nextDueDate =
      row.due_day === null ? null : nextDueDateForMonth(row.due_day, env.today);
    card = {
      amountOwed,
      creditLimit,
      availableCredit,
      dueDay: row.due_day,
      nextDueDate,
    };
  }

  const warnings: WarningCode[] = [];
  if (row.type === 'CARD') {
    const owed = amountOwed ?? balance;
    if (compareMoney(owed, '0') < 0) warnings.push('CARD_OVERPAID');
    if (creditLimit !== null && compareMoney(owed, creditLimit) > 0) {
      warnings.push('OVER_CREDIT_LIMIT');
    }
  } else if (compareMoney(balance, '0') < 0) {
    warnings.push('NEGATIVE_BALANCE');
  }

  let reportingValue: ValuationDto | null = null;
  if (row.currency === env.reportingCurrency) {
    reportingValue = {
      amount: formatMoneyToScale(balance, reportingDecimals),
      currency: env.reportingCurrency,
      rate: '1',
      rateDate: env.today,
      source: 'SAME_CURRENCY',
    };
  } else {
    const rateRow = env.rates.get(row.currency);
    if (rateRow !== undefined) {
      reportingValue = {
        amount: multiplyMoneyByRate(balance, rateRow.rate, reportingDecimals),
        currency: env.reportingCurrency,
        rate: normalizeRateString(rateRow.rate),
        rateDate: rateRow.rate_date,
        source: rateRow.source,
      };
    }
  }

  return {
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    status: row.status,
    description: row.description,
    balance,
    reportingValue,
    withdrawalFee,
    card,
    warnings,
  };
}

function dtoRecord(dto: AccountDto): Record<string, unknown> {
  return dto as unknown as Record<string, unknown>;
}

@Injectable()
export class AccountsService implements OnModuleDestroy {
  private pools: DatabasePools | undefined;

  // Pools are created lazily so compiling/testing modules without database environment variables
  // stays side-effect free (same pattern as M1 DatabaseConnection and IdempotencyService).
  private getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
  }

  async onModuleDestroy(): Promise<void> {
    const pools = this.pools;
    this.pools = undefined;
    if (pools) await pools.end();
  }

  private async loadCurrencies(client: PoolClient): Promise<Map<string, number>> {
    const result = await client.query<{ code: string; decimal_places: number }>(
      'SELECT code::text AS code, decimal_places FROM currencies',
    );
    const map = new Map<string, number>();
    for (const row of result.rows) map.set(row.code, row.decimal_places);
    return map;
  }

  private async loadLatestRates(
    client: PoolClient,
    userId: string,
    quoteCurrency: string,
    asOfDate: string,
  ): Promise<Map<string, RateRow>> {
    const result = await client.query<RateRow>(
      `SELECT DISTINCT ON (base)
              base::text AS base, quote::text AS quote, rate::text AS rate,
              to_char(rate_date, 'YYYY-MM-DD') AS rate_date, source
         FROM exchange_rates
        WHERE quote::text = $2
          AND rate_date <= $3::date
          AND (user_id IS NULL OR user_id = $1)
        ORDER BY base, rate_date DESC, (user_id IS NOT NULL) DESC, fetched_at DESC`,
      [userId, quoteCurrency, asOfDate],
    );
    const map = new Map<string, RateRow>();
    for (const row of result.rows) map.set(row.base, row);
    return map;
  }

  private async loadDtoEnvironment(
    client: PoolClient,
    actor: AccountActor,
    currencies: ReadonlyMap<string, number>,
  ): Promise<DtoEnvironment> {
    const today = localToday(actor.timeZone);
    const rates = await this.loadLatestRates(
      client,
      actor.userId,
      actor.reportingCurrency,
      today,
    );
    return { currencies, reportingCurrency: actor.reportingCurrency, today, rates };
  }

  private async lockAccount(
    client: PoolClient,
    userId: string,
    accountId: string,
  ): Promise<AccountRow | null> {
    const result = await client.query<AccountRow>(
      `SELECT ${ACCOUNT_ROW_COLUMNS}
         FROM accounts WHERE user_id = $1 AND id = $2 FOR UPDATE`,
      [userId, accountId],
    );
    return result.rows[0] ?? null;
  }

  private async fetchAccountWithBalance(
    client: PoolClient,
    userId: string,
    accountId: string,
  ): Promise<AccountWithBalanceRow> {
    const result = await client.query<AccountWithBalanceRow>(
      `${ACCOUNT_SELECT} WHERE a.user_id = $1 AND a.id = $2`,
      [userId, accountId],
    );
    const row = result.rows[0];
    if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
    return row;
  }

  private async queryAccounts(
    client: PoolClient,
    userId: string,
    status: AccountStatus | null,
  ): Promise<readonly AccountWithBalanceRow[]> {
    if (status === null) {
      const result = await client.query<AccountWithBalanceRow>(
        `${ACCOUNT_SELECT} WHERE a.user_id = $1 ORDER BY a.name, a.id`,
        [userId],
      );
      return result.rows;
    }
    const result = await client.query<AccountWithBalanceRow>(
      `${ACCOUNT_SELECT} WHERE a.user_id = $1 AND a.status = $2 ORDER BY a.name, a.id`,
      [userId, status],
    );
    return result.rows;
  }

  async list(actor: AccountActor, query: unknown): Promise<AccountListDto> {
    const parsed = parseAccountsQuery(query);
    return this.getPools().withUserTx(actor.userId, async (client) => {
      const currencies = await this.loadCurrencies(client);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const rows = await this.queryAccounts(client, actor.userId, parsed.status);
      return { items: rows.map((row) => buildAccountDto(row, env)) };
    });
  }

  async get(actor: AccountActor, id: string): Promise<AccountDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(actor.userId, async (client) => {
      const currencies = await this.loadCurrencies(client);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const row = await this.fetchAccountWithBalance(client, actor.userId, id);
      return buildAccountDto(row, env);
    });
  }

  async create(
    context: IdempotencyRequestContext,
    actor: AccountActor,
    body: unknown,
  ): Promise<AccountDto> {
    const candidate = candidateCurrency(body);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const currencies = await this.loadCurrencies(client);
      const decimals = candidate === null ? null : (currencies.get(candidate) ?? null);
      const parsed = parseAccountCreateBody(body, decimals, actor.timeZone);

      const inserted = await client.query<AccountRow>(
        `INSERT INTO accounts
           (user_id, name, type, currency, description, withdrawal_fee, credit_limit, due_day)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8)
         RETURNING ${ACCOUNT_ROW_COLUMNS}`,
        [
          actor.userId,
          parsed.name,
          parsed.type,
          parsed.currency,
          parsed.description,
          parsed.withdrawalFee,
          parsed.creditLimit,
          parsed.dueDay,
        ],
      );
      const account = inserted.rows[0];
      if (account === undefined) throw new Error('account insert returned no row');

      if (parsed.openingBalance !== null && !parsed.openingBalance.isZero) {
        await postOpeningBalance(client, {
          userId: actor.userId,
          accountId: account.id,
          currency: account.currency,
          effectiveDate: parsed.openingBalance.date,
          accountAmount: parsed.openingBalance.accountAmount,
        });
      }

      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_CREATE,
        actorId: actor.userId,
        targetId: account.id,
        requestId: actor.requestId,
      });

      const row = await this.fetchAccountWithBalance(client, actor.userId, account.id);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const dto = buildAccountDto(row, env);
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
    actor: AccountActor,
    id: string,
    body: unknown,
  ): Promise<AccountDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const locked = await this.lockAccount(client, actor.userId, id);
      if (locked === null) throw SeerError.fromCode('NOT_FOUND');
      const currencies = await this.loadCurrencies(client);
      const decimals = decimalPlacesFor(currencies, locked.currency);
      const parsed = parseAccountUpdateBody(body, locked.type, locked.currency, decimals);

      const assignments: string[] = [];
      const values: unknown[] = [actor.userId, locked.id];
      if (parsed.hasName) {
        values.push(parsed.name ?? null);
        assignments.push(`name = $${String(values.length)}`);
      }
      if (parsed.hasDescription) {
        values.push(parsed.description ?? null);
        assignments.push(`description = $${String(values.length)}`);
      }
      if (parsed.hasWithdrawalFee) {
        values.push(parsed.withdrawalFee ?? null);
        assignments.push(`withdrawal_fee = $${String(values.length)}::numeric`);
      }
      if (parsed.hasCreditLimit) {
        values.push(parsed.creditLimit ?? null);
        assignments.push(`credit_limit = $${String(values.length)}::numeric`);
      }
      if (parsed.hasDueDay) {
        values.push(parsed.dueDay ?? null);
        assignments.push(`due_day = $${String(values.length)}`);
      }
      if (assignments.length === 0) {
        const fields: ErrorField[] = [
          { path: 'body', code: 'REQUIRED', message: 'At least one field is required.' },
        ];
        throw validationFailed(fields);
      }
      await client.query(
        `UPDATE accounts SET ${assignments.join(', ')} WHERE user_id = $1 AND id = $2`,
        values,
      );
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_UPDATE,
        actorId: actor.userId,
        targetId: locked.id,
        requestId: actor.requestId,
      });
      const row = await this.fetchAccountWithBalance(client, actor.userId, locked.id);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const dto = buildAccountDto(row, env);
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
    actor: AccountActor,
    id: string,
  ): Promise<AccountDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const locked = await this.lockAccount(client, actor.userId, id);
      if (locked === null) throw SeerError.fromCode('NOT_FOUND');
      const currencies = await this.loadCurrencies(client);

      if (locked.status !== 'ARCHIVED') {
        const balanceResult = await client.query<{ balance: string }>(
          `SELECT COALESCE(SUM(p.amount), 0)::text AS balance
             FROM ledger_accounts l
             JOIN postings p ON p.ledger_account_id = l.id AND p.user_id = l.user_id
             JOIN transactions t ON t.id = p.transaction_id AND t.user_id = p.user_id
              AND t.status = 'POSTED'
            WHERE l.user_id = $1 AND l.account_id = $2`,
          [actor.userId, locked.id],
        );
        const balanceRaw = balanceResult.rows[0]?.balance ?? '0';
        if (!isZeroDecimalText(balanceRaw)) throw SeerError.fromCode('ACCOUNT_NOT_EMPTY');
        await client.query(
          `UPDATE accounts SET status = 'ARCHIVED' WHERE user_id = $1 AND id = $2`,
          [actor.userId, locked.id],
        );
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_ARCHIVE,
          actorId: actor.userId,
          targetId: locked.id,
          requestId: actor.requestId,
        });
      }

      const row = await this.fetchAccountWithBalance(client, actor.userId, locked.id);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const dto = buildAccountDto(row, env);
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
    actor: AccountActor,
    id: string,
  ): Promise<AccountDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const locked = await this.lockAccount(client, actor.userId, id);
      if (locked === null) throw SeerError.fromCode('NOT_FOUND');
      const currencies = await this.loadCurrencies(client);

      if (locked.status === 'ARCHIVED') {
        await client.query(
          `UPDATE accounts SET status = 'ACTIVE' WHERE user_id = $1 AND id = $2`,
          [actor.userId, locked.id],
        );
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_UPDATE,
          actorId: actor.userId,
          targetId: locked.id,
          requestId: actor.requestId,
          metadata: { result_code: 'UNARCHIVED' },
        });
      }

      const row = await this.fetchAccountWithBalance(client, actor.userId, locked.id);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const dto = buildAccountDto(row, env);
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
    actor: AccountActor,
    id: string,
  ): Promise<void> {
    assertUuidOrNotFound(id);
    await this.getPools().withUserTx(context.userId, async (client) => {
      const locked = await this.lockAccount(client, actor.userId, id);
      if (locked === null) throw SeerError.fromCode('NOT_FOUND');
      const postings = await client.query(
        `SELECT 1 FROM postings p
           JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
          WHERE p.user_id = $1 AND l.account_id = $2
          LIMIT 1`,
        [actor.userId, locked.id],
      );
      if ((postings.rowCount ?? 0) > 0) throw SeerError.fromCode('ACCOUNT_NOT_EMPTY');
      await client.query('DELETE FROM accounts WHERE user_id = $1 AND id = $2', [
        actor.userId,
        locked.id,
      ]);
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_DELETE,
        actorId: actor.userId,
        targetId: locked.id,
        requestId: actor.requestId,
      });
      await recordIdempotencySuccess(client, context, {
        status: 204,
        resourceId: locked.id,
      });
    });
  }

  async updateOpeningBalance(
    context: IdempotencyRequestContext,
    actor: AccountActor,
    id: string,
    body: unknown,
  ): Promise<AccountDto> {
    assertUuidOrNotFound(id);
    return this.getPools().withUserTx(context.userId, async (client) => {
      const locked = await this.lockAccount(client, actor.userId, id);
      if (locked === null) throw SeerError.fromCode('NOT_FOUND');
      if (locked.status !== 'ACTIVE') throw SeerError.fromCode('ACCOUNT_ARCHIVED');
      const currencies = await this.loadCurrencies(client);
      const decimals = decimalPlacesFor(currencies, locked.currency);
      const parsed = parseOpeningBalanceUpdateBody(
        body,
        locked.type,
        locked.currency,
        decimals,
        actor.timeZone,
      );

      const accountLedgerId = await loadAccountLedgerId(client, actor.userId, locked.id);
      const live = await findLiveOpeningBalance(client, actor.userId, accountLedgerId);
      const target = parsed.openingBalance;
      let reason: string | null = null;

      if (target === null || target.isZero) {
        if (live !== null) {
          await reverseOpeningBalance(client, {
            userId: actor.userId,
            originalId: live.id,
            originalEffectiveDate: live.effectiveDate,
          });
          reason = 'OPENING_BALANCE_REMOVED';
        }
      } else if (live === null) {
        await postOpeningBalance(client, {
          userId: actor.userId,
          accountId: locked.id,
          currency: locked.currency,
          effectiveDate: target.date,
          accountAmount: target.accountAmount,
        });
        reason = 'OPENING_BALANCE_SET';
      } else {
        await correctOpeningBalance(client, {
          userId: actor.userId,
          accountId: locked.id,
          currency: locked.currency,
          originalId: live.id,
          originalEffectiveDate: live.effectiveDate,
          newEffectiveDate: target.date,
          newAccountAmount: target.accountAmount,
        });
        reason = 'OPENING_BALANCE_REPLACED';
      }

      if (reason !== null) {
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_UPDATE,
          actorId: actor.userId,
          targetId: locked.id,
          requestId: actor.requestId,
          metadata: { reason_code: reason },
        });
      }

      const row = await this.fetchAccountWithBalance(client, actor.userId, locked.id);
      const env = await this.loadDtoEnvironment(client, actor, currencies);
      const dto = buildAccountDto(row, env);
      await recordIdempotencySuccess(client, context, {
        status: 200,
        body: dtoRecord(dto),
        resourceId: dto.id,
      });
      return dto;
    });
  }
}
