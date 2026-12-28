// Loads a posted transaction and assembles the contract Transaction DTO
// (docs/planning/07-API-Contract.md section 8) under the caller's app_user transaction.
import type { QueryExecutor } from '../../db/index.js';
import type { Currency } from '../../auth/auth.types.js';
import { SeerError } from '../../common/errors/index.js';
import { compareMoney, negateMoney } from '../../common/index.js';
import type {
  AccountType,
  CorrectionRole,
  FxDto,
  PostingDto,
  SystemCode,
  TransactionDto,
  TxnType,
  WarningCode,
} from './transactions.types.js';

interface TransactionRow {
  id: string;
  type: TxnType;
  effective_date: string;
  posted_at: Date;
  payee: string | null;
  notes: string | null;
  fx_rate: string | null;
  fx_rate_date: string | null;
  fx_rate_source: string | null;
  original_transaction_id: string | null;
  correction_id: string | null;
  correction_role: CorrectionRole | null;
  reversed_by_id: string | null;
}

interface PostingRow {
  amount: string;
  currency: string;
  account_id: string | null;
  category_id: string | null;
  system_code: SystemCode | null;
}

interface TagRow {
  tag_id: string;
}

interface AccountWarningRow {
  id: string;
  type: AccountType;
  credit_limit: string | null;
}

interface BalanceRow {
  account_id: string;
  balance: string;
}

const WARNING_ORDER: readonly WarningCode[] = [
  'NEGATIVE_BALANCE',
  'CARD_OVERPAID',
  'OVER_CREDIT_LIMIT',
];

function toIsoTimestamp(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export async function computeAccountWarnings(
  client: QueryExecutor,
  userId: string,
  accountIds: readonly string[],
): Promise<WarningCode[]> {
  const unique = [...new Set(accountIds)];
  if (unique.length === 0) return [];
  const accountsResult = await client.query<AccountWarningRow>(
    `SELECT id::text AS id, type, credit_limit::text AS credit_limit
       FROM accounts
      WHERE user_id = $1::uuid AND id = ANY($2::uuid[])`,
    [userId, unique],
  );
  const balancesResult = await client.query<BalanceRow>(
    `SELECT l.account_id::text AS account_id, COALESCE(SUM(p.amount), 0)::text AS balance
       FROM ledger_accounts l
       JOIN postings p ON p.ledger_account_id = l.id AND p.user_id = l.user_id
       JOIN transactions t
         ON t.id = p.transaction_id AND t.user_id = p.user_id AND t.status = 'POSTED'
      WHERE l.user_id = $1::uuid AND l.account_id = ANY($2::uuid[])
      GROUP BY l.account_id`,
    [userId, unique],
  );
  const balances = new Map<string, string>(
    balancesResult.rows.map((row) => [row.account_id, row.balance]),
  );
  const found = new Set<WarningCode>();
  for (const account of accountsResult.rows) {
    const balance = balances.get(account.id) ?? '0';
    if (account.type === 'CARD') {
      if (compareMoney(balance, '0') > 0) found.add('CARD_OVERPAID');
      if (
        account.credit_limit !== null &&
        compareMoney(negateMoney(balance), account.credit_limit) > 0
      ) {
        found.add('OVER_CREDIT_LIMIT');
      }
    } else if (compareMoney(balance, '0') < 0) {
      found.add('NEGATIVE_BALANCE');
    }
  }
  return WARNING_ORDER.filter((code) => found.has(code));
}

export async function loadTransactionDto(
  client: QueryExecutor,
  userId: string,
  transactionId: string,
): Promise<TransactionDto> {
  const transactionResult = await client.query<TransactionRow>(
    `SELECT t.id::text AS id, t.type, t.effective_date::text AS effective_date, t.posted_at,
            t.payee, t.notes,
            t.fx_rate::text AS fx_rate, t.fx_rate_date::text AS fx_rate_date, t.fx_rate_source,
            t.original_transaction_id::text AS original_transaction_id,
            t.correction_id::text AS correction_id, t.correction_role,
            r.id::text AS reversed_by_id
       FROM transactions t
       LEFT JOIN transactions r
         ON r.user_id = t.user_id AND r.original_transaction_id = t.id
        AND r.type = 'REVERSAL' AND r.status = 'POSTED'
      WHERE t.user_id = $1::uuid AND t.id = $2::uuid AND t.status = 'POSTED'`,
    [userId, transactionId],
  );
  const row = transactionResult.rows[0];
  if (row === undefined) throw SeerError.fromCode('NOT_FOUND');

  const postingsResult = await client.query<PostingRow>(
    `SELECT p.amount::text AS amount, p.currency::text AS currency,
            l.account_id::text AS account_id, l.category_id::text AS category_id,
            l.system_code
       FROM postings p
       JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.user_id = $1::uuid AND p.transaction_id = $2::uuid
      ORDER BY p.id`,
    [userId, transactionId],
  );
  const postings: PostingDto[] = [];
  const accountIds: string[] = [];
  for (const posting of postingsResult.rows) {
    const currency = posting.currency.trim() as Currency;
    if (posting.account_id !== null) {
      accountIds.push(posting.account_id);
      postings.push({ amount: posting.amount, currency, accountId: posting.account_id });
    } else if (posting.category_id !== null) {
      postings.push({ amount: posting.amount, currency, categoryId: posting.category_id });
    } else if (posting.system_code !== null) {
      postings.push({ amount: posting.amount, currency, system: posting.system_code });
    } else {
      throw new Error('Posting references an unknown ledger account kind');
    }
  }

  const tagsResult = await client.query<TagRow>(
    `SELECT tag_id::text AS tag_id FROM transaction_tags
      WHERE user_id = $1::uuid AND transaction_id = $2::uuid
      ORDER BY tag_id`,
    [userId, transactionId],
  );

  const fx: FxDto | null =
    row.fx_rate !== null && row.fx_rate_date !== null && row.fx_rate_source !== null
      ? { rate: row.fx_rate, rateDate: row.fx_rate_date, source: row.fx_rate_source }
      : null;
  const correction =
    row.correction_id !== null && row.correction_role !== null
      ? { id: row.correction_id, role: row.correction_role }
      : null;

  const warnings = await computeAccountWarnings(client, userId, accountIds);
  return {
    id: row.id,
    type: row.type,
    date: row.effective_date,
    postedAt: toIsoTimestamp(row.posted_at),
    postings,
    payee: row.payee,
    notes: row.notes,
    tagIds: tagsResult.rows.map((tag) => tag.tag_id),
    fx,
    originalTransactionId: row.original_transaction_id,
    reversedById: row.reversed_by_id,
    correction,
    warnings,
  };
}
