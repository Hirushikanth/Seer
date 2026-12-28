import { Inject, Injectable } from '@nestjs/common';
import { insertAuditEvent } from '../audit/index.js';
import { toIso } from '../auth/dto.js';
import type { RequestMeta } from '../auth/auth.types.js';
import { CLOCK, type Clock } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import { AppConfig } from '../config/index.js';
import { DATABASE_POOLS, type QueryExecutor, type SharedDatabase } from '../db/index.js';
import { rateLimitAddressHash } from '../ratelimit/index.js';
import { buildExportCsvFiles } from './export.csv.js';
import { collectUsedCurrencies, serializeExportJson } from './export.dataset.js';
import { ExportRateLimitService } from './export.rate-limit.js';
import type {
  ExportAccount,
  ExportBudget,
  ExportCategory,
  ExportDataset,
  ExportDraft,
  ExportFile,
  ExportFx,
  ExportOpeningBalance,
  ExportPosting,
  ExportRate,
  ExportTag,
  ExportTransaction,
  ExportUser,
} from './export.types.js';
import { parseExportBody } from './export.validation.js';
import { createStoredZip } from './export.zip.js';

// Data export (POST /profile/export) for docs/planning/07-API-Contract.md sections 3 and 7
// ("Settings, export and deletion"): authenticated route, session resolved by SessionGuard under
// app_auth, all reads and the privacy.export audit row run in ONE app_user transaction with
// SET LOCAL app.user_id (db.withUserTx). Explicit user_id predicates accompany RLS as defense in
// depth. No credential/identity tables are read: only users profile/settings columns granted to
// app_user, ledger tables, and exchange_rates rows scoped by policy (own manual rows and global
// fetched rows).
//
// Rate limits run before body validation or any data read. Export is not a starred operation
// (not a financial mutation / not in the contract section 5 list), so no Idempotency-Key is
// required or recorded; a supplied header is ignored. Filenames follow
// seer-export-<YYYYMMDDTHHMMSSZ>.json|zip using the server UTC clock.

interface ExportUserRow {
  id: string;
  username: string;
  reporting_currency: string;
  time_zone: string;
  preferences: unknown;
  adult_attested_at: Date;
  terms_version: string;
  privacy_notice_version: string;
  created_at: Date;
  deletion_requested_at: Date | null;
  deletion_effective_at: Date | null;
}

interface AccountRow {
  id: string;
  name: string;
  type: string;
  currency: string;
  status: string;
  description: string | null;
  withdrawal_fee: string | null;
  credit_limit: string | null;
  due_day: number | null;
}

interface OpeningBalanceRow {
  account_id: string;
  transaction_id: string;
  effective_date: string;
  amount: string;
}

interface CategoryRow {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
  archived_at: Date | null;
  system_key: string | null;
}

interface TagRow {
  id: string;
  name: string;
  archived_at: Date | null;
  used: boolean;
}

interface DraftRow {
  id: string;
  payload: unknown;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
}

interface TransactionRow {
  id: string;
  type: string;
  effective_date: string;
  posted_at: Date;
  payee: string | null;
  notes: string | null;
  fx_rate: string | null;
  fx_rate_date: string | null;
  fx_rate_source: string | null;
  original_transaction_id: string | null;
  correction_id: string | null;
  correction_role: string | null;
  reversed_by_id: string | null;
}

interface PostingRow {
  id: string;
  transaction_id: string;
  ledger_account_id: string;
  amount: string;
  currency: string;
  account_id: string | null;
  category_id: string | null;
  system_code: string | null;
}

interface TransactionTagRow {
  transaction_id: string;
  tag_id: string;
}

interface BudgetRow {
  id: string;
  month: string;
  category_id: string | null;
  limit_amount: string;
  currency: string;
}

interface RateRow {
  id: string;
  base: string;
  quote: string;
  rate_date: string;
  rate: string;
  source: string;
  fetched_at: Date;
}

const USER_SQL = `
SELECT id::text AS id, username, reporting_currency::text AS reporting_currency,
       time_zone, preferences, adult_attested_at, terms_version, privacy_notice_version,
       created_at, deletion_requested_at, deletion_effective_at
  FROM users
 WHERE id = $1::uuid`;

const ACCOUNTS_SQL = `
SELECT id::text AS id, name, type, currency::text AS currency, status, description,
       withdrawal_fee::text AS withdrawal_fee, credit_limit::text AS credit_limit, due_day
  FROM accounts
 WHERE user_id = $1::uuid
 ORDER BY name, id`;

// Live (unreversed) opening balance per account, mirroring findLiveOpeningBalance in the
// accounts lane: latest POSTED OPENING_BALANCE touching the account ledger.
const OPENING_BALANCES_SQL = `
SELECT DISTINCT ON (a.id)
       a.id::text AS account_id,
       t.id::text AS transaction_id,
       t.effective_date::text AS effective_date,
       p.amount::text AS amount
  FROM accounts a
  JOIN ledger_accounts l
    ON l.user_id = a.user_id AND l.account_id = a.id AND l.kind = 'ACCOUNT'
  JOIN postings p
    ON p.user_id = l.user_id AND p.ledger_account_id = l.id
  JOIN transactions t
    ON t.id = p.transaction_id AND t.user_id = p.user_id
   AND t.status = 'POSTED' AND t.type = 'OPENING_BALANCE'
 WHERE a.user_id = $1::uuid
   AND NOT EXISTS (
     SELECT 1 FROM transactions r
      WHERE r.user_id = t.user_id
        AND r.original_transaction_id = t.id
        AND r.type = 'REVERSAL'
        AND r.status = 'POSTED')
 ORDER BY a.id, t.posted_at DESC, t.id DESC`;

const CATEGORIES_SQL = `
SELECT id::text AS id, name, kind, parent_id::text AS parent_id, archived_at, system_key
  FROM categories
 WHERE user_id = $1::uuid
 ORDER BY kind, name, id`;

const TAGS_SQL = `
SELECT t.id::text AS id, t.name, t.archived_at,
       EXISTS (
         SELECT 1 FROM transaction_tags tt
          WHERE tt.user_id = t.user_id AND tt.tag_id = t.id
       ) AS used
  FROM tags t
 WHERE t.user_id = $1::uuid
 ORDER BY t.name, t.id`;

// All stored drafts for the user are exported (including ones past expires_at that have not
// been purged yet) so the export mirrors the user's stored data; expiresAt is derived as
// updated_at + 90 days exactly as the drafts API defines it.
const DRAFTS_SQL = `
SELECT id::text AS id, payload, created_at, updated_at,
       updated_at + interval '90 days' AS expires_at
  FROM transaction_drafts
 WHERE user_id = $1::uuid
 ORDER BY created_at, id`;

const TRANSACTIONS_SQL = `
SELECT t.id::text AS id, t.type, t.effective_date::text AS effective_date, t.posted_at,
       t.payee, t.notes, t.fx_rate::text AS fx_rate,
       t.fx_rate_date::text AS fx_rate_date, t.fx_rate_source,
       t.original_transaction_id::text AS original_transaction_id,
       t.correction_id::text AS correction_id, t.correction_role,
       r.id::text AS reversed_by_id
  FROM transactions t
  LEFT JOIN transactions r
    ON r.user_id = t.user_id AND r.original_transaction_id = t.id
   AND r.type = 'REVERSAL' AND r.status = 'POSTED'
 WHERE t.user_id = $1::uuid AND t.status = 'POSTED'
 ORDER BY t.effective_date, t.posted_at, t.id`;

const POSTINGS_SQL = `
SELECT p.id::text AS id, p.transaction_id::text AS transaction_id,
       p.ledger_account_id::text AS ledger_account_id,
       p.amount::text AS amount, p.currency::text AS currency,
       l.account_id::text AS account_id, l.category_id::text AS category_id,
       l.system_code
  FROM postings p
  JOIN transactions t
    ON t.id = p.transaction_id AND t.user_id = p.user_id AND t.status = 'POSTED'
  JOIN ledger_accounts l
    ON l.id = p.ledger_account_id AND l.user_id = p.user_id
 WHERE p.user_id = $1::uuid
 ORDER BY p.id`;

const TRANSACTION_TAGS_SQL = `
SELECT tt.transaction_id::text AS transaction_id, tt.tag_id::text AS tag_id
  FROM transaction_tags tt
  JOIN transactions t
    ON t.id = tt.transaction_id AND t.user_id = tt.user_id AND t.status = 'POSTED'
 WHERE tt.user_id = $1::uuid
 ORDER BY tt.transaction_id, tt.tag_id`;

const BUDGETS_SQL = `
SELECT id::text AS id, month::text AS month, category_id::text AS category_id,
       limit_amount::text AS limit_amount, currency::text AS currency
  FROM budgets
 WHERE user_id = $1::uuid
 ORDER BY month, category_id NULLS FIRST, id`;

const MANUAL_RATES_SQL = `
SELECT id::text AS id, base::text AS base, quote::text AS quote,
       rate_date::text AS rate_date, rate::text AS rate, source, fetched_at
  FROM exchange_rates
 WHERE user_id = $1::uuid AND source = 'MANUAL'
 ORDER BY rate_date, base, quote, id`;

// Global fetched rows (user_id IS NULL) whose base and quote both appear in the user's data
// currencies (see collectUsedCurrencies / export.dataset.ts for the selection rule).
const RATES_USED_SQL = `
SELECT id::text AS id, base::text AS base, quote::text AS quote,
       rate_date::text AS rate_date, rate::text AS rate, source, fetched_at
  FROM exchange_rates
 WHERE user_id IS NULL
   AND base::text = ANY($1::text[])
   AND quote::text = ANY($1::text[])
 ORDER BY base, quote, rate_date, source, id`;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toExportRate(row: RateRow): ExportRate {
  return {
    id: row.id,
    base: row.base,
    quote: row.quote,
    date: row.rate_date,
    rate: row.rate,
    source: row.source,
    fetchedAt: toIso(row.fetched_at),
  };
}

function filenameStamp(date: Date): string {
  return date.toISOString().replaceAll('-', '').replaceAll(':', '').replace(/\.\d{3}Z$/, 'Z');
}

@Injectable()
export class ExportService {
  constructor(
    @Inject(DATABASE_POOLS) private readonly db: SharedDatabase,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly rateLimit: ExportRateLimitService,
  ) {}

  async exportData(userId: string, meta: RequestMeta, body: unknown): Promise<ExportFile> {
    // Both per-user and per-address limits are checked before validation or any data work.
    await this.rateLimit.consume(userId, meta.address);
    const format = parseExportBody(body);

    const now = new Date(this.clock());
    const generatedAt = now.toISOString();
    const addressHash = rateLimitAddressHash(this.config.get().rateLimitHmacKey, meta.address);

    const dataset = await this.db.withUserTx(userId, async (client) => {
      const loaded = await this.loadDataset(client, userId, generatedAt);
      await insertAuditEvent(client, {
        action: 'privacy.export',
        targetType: 'user',
        actorId: userId,
        targetId: userId,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        // 'format' is not a registered audit_metadata_keys entry, so the format is recorded
        // through the allow-listed 'scope' key instead.
        metadata: {
          scope: format === 'json' ? 'profile.export.json' : 'profile.export.csv',
        },
      });
      return loaded;
    });

    const stamp = filenameStamp(now);
    if (format === 'json') {
      return {
        filename: `seer-export-${stamp}.json`,
        contentType: 'application/json; charset=utf-8',
        body: serializeExportJson(dataset),
      };
    }
    const csvFiles = buildExportCsvFiles(dataset);
    const zip = createStoredZip(
      csvFiles.map((file) => ({ name: file.name, data: Buffer.from(file.content, 'utf8') })),
      now,
    );
    return {
      filename: `seer-export-${stamp}.zip`,
      contentType: 'application/zip',
      body: zip,
    };
  }

  private async loadDataset(
    client: QueryExecutor,
    userId: string,
    generatedAt: string,
  ): Promise<ExportDataset> {
    const userResult = await client.query<ExportUserRow>(USER_SQL, [userId]);
    const userRow = userResult.rows[0];
    if (userRow === undefined) throw SeerError.fromCode('NOT_FOUND');

    const user: ExportUser = {
      id: userRow.id,
      username: userRow.username,
      reportingCurrency: userRow.reporting_currency,
      timeZone: userRow.time_zone,
      preferences: asRecord(userRow.preferences),
      adultAttestedAt: toIso(userRow.adult_attested_at),
      termsVersion: userRow.terms_version,
      privacyNoticeVersion: userRow.privacy_notice_version,
      createdAt: toIso(userRow.created_at),
      deletionRequestedAt:
        userRow.deletion_requested_at === null ? null : toIso(userRow.deletion_requested_at),
      deletionEffectiveAt:
        userRow.deletion_effective_at === null ? null : toIso(userRow.deletion_effective_at),
    };

    const openingResult = await client.query<OpeningBalanceRow>(OPENING_BALANCES_SQL, [userId]);
    const openingByAccount = new Map<string, ExportOpeningBalance>();
    for (const row of openingResult.rows) {
      openingByAccount.set(row.account_id, {
        transactionId: row.transaction_id,
        date: row.effective_date,
        amount: row.amount,
      });
    }

    const accountResult = await client.query<AccountRow>(ACCOUNTS_SQL, [userId]);
    const accounts: ExportAccount[] = accountResult.rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      currency: row.currency,
      status: row.status,
      description: row.description,
      withdrawalFee: row.withdrawal_fee,
      creditLimit: row.credit_limit,
      dueDay: row.due_day,
      openingBalance: openingByAccount.get(row.id) ?? null,
    }));

    const categoryResult = await client.query<CategoryRow>(CATEGORIES_SQL, [userId]);
    const categories: ExportCategory[] = categoryResult.rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      parentId: row.parent_id,
      archivedAt: row.archived_at === null ? null : toIso(row.archived_at),
      systemKey: row.system_key,
      builtIn: row.system_key !== null,
    }));

    const tagResult = await client.query<TagRow>(TAGS_SQL, [userId]);
    const tags: ExportTag[] = tagResult.rows.map((row) => ({
      id: row.id,
      name: row.name,
      archivedAt: row.archived_at === null ? null : toIso(row.archived_at),
      used: row.used,
    }));

    const draftResult = await client.query<DraftRow>(DRAFTS_SQL, [userId]);
    const drafts: ExportDraft[] = draftResult.rows.map((row) => ({
      id: row.id,
      data: asRecord(row.payload),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      expiresAt: toIso(row.expires_at),
    }));

    const postingResult = await client.query<PostingRow>(POSTINGS_SQL, [userId]);
    const postingsByTransaction = new Map<string, ExportPosting[]>();
    for (const row of postingResult.rows) {
      const posting: ExportPosting = {
        id: row.id,
        ledgerAccountId: row.ledger_account_id,
        amount: row.amount,
        currency: row.currency,
        accountId: row.account_id,
        categoryId: row.category_id,
        systemCode: row.system_code,
      };
      const existing = postingsByTransaction.get(row.transaction_id);
      if (existing === undefined) postingsByTransaction.set(row.transaction_id, [posting]);
      else existing.push(posting);
    }

    const tagLinkResult = await client.query<TransactionTagRow>(TRANSACTION_TAGS_SQL, [userId]);
    const tagsByTransaction = new Map<string, string[]>();
    for (const row of tagLinkResult.rows) {
      const existing = tagsByTransaction.get(row.transaction_id);
      if (existing === undefined) tagsByTransaction.set(row.transaction_id, [row.tag_id]);
      else existing.push(row.tag_id);
    }

    const transactionResult = await client.query<TransactionRow>(TRANSACTIONS_SQL, [userId]);
    const transactions: ExportTransaction[] = transactionResult.rows.map((row) => {
      const fx: ExportFx | null =
        row.fx_rate !== null && row.fx_rate_date !== null && row.fx_rate_source !== null
          ? { rate: row.fx_rate, rateDate: row.fx_rate_date, source: row.fx_rate_source }
          : null;
      return {
        id: row.id,
        type: row.type,
        effectiveDate: row.effective_date,
        postedAt: toIso(row.posted_at),
        payee: row.payee,
        notes: row.notes,
        fx,
        originalTransactionId: row.original_transaction_id,
        reversedById: row.reversed_by_id,
        correction:
          row.correction_id !== null && row.correction_role !== null
            ? { id: row.correction_id, role: row.correction_role }
            : null,
        tagIds: tagsByTransaction.get(row.id) ?? [],
        postings: postingsByTransaction.get(row.id) ?? [],
      };
    });

    const budgetResult = await client.query<BudgetRow>(BUDGETS_SQL, [userId]);
    const budgets: ExportBudget[] = budgetResult.rows.map((row) => ({
      id: row.id,
      month: row.month,
      categoryId: row.category_id,
      limit: row.limit_amount,
      currency: row.currency,
    }));

    const manualRateResult = await client.query<RateRow>(MANUAL_RATES_SQL, [userId]);
    const manualRates = manualRateResult.rows.map(toExportRate);

    const dataset: ExportDataset = {
      generatedAt,
      user,
      accounts,
      categories,
      tags,
      drafts,
      transactions,
      budgets,
      manualRates,
      ratesUsed: [],
    };

    const currencies = collectUsedCurrencies(dataset);
    const rateResult = await client.query<RateRow>(RATES_USED_SQL, [currencies]);
    dataset.ratesUsed = rateResult.rows.map(toExportRate);
    return dataset;
  }
}
