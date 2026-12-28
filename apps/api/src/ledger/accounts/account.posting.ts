// Low-level opening-balance posting path for the accounts lane (direct SQL under app_user).
// The transactions lane owns the general Posting Engine; this module keeps the opening-balance
// template self-contained as its own small path:
// - OPENING_BALANCE transaction: DRAFT insert, two postings (account ledger + SYSTEM
//   OPENING_EQUITY in the account currency), then POSTED update.
// - Reversal: REVERSAL mirroring the original postings on the original effective date.
// - Correction: corrections row + REVERSAL (role REVERSAL) + OPENING_BALANCE replacement (role
//   REPLACEMENT), validated by the schema's deferred check_correction trigger at COMMIT.
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { negateMoney } from '../../common/index.js';

export interface LiveOpeningBalance {
  readonly id: string;
  readonly effectiveDate: string;
}

export interface OriginalPosting {
  readonly ledger_account_id: string;
  readonly currency: string;
  readonly amount: string;
}

export async function loadAccountLedgerId(
  client: PoolClient,
  userId: string,
  accountId: string,
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM ledger_accounts
      WHERE user_id = $1 AND account_id = $2 AND kind = 'ACCOUNT'`,
    [userId, accountId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('account ledger account is missing');
  return id;
}

export async function getOrCreateOpeningEquityLedger(
  client: PoolClient,
  userId: string,
  currency: string,
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO ledger_accounts (user_id, kind, currency, system_code)
     VALUES ($1, 'SYSTEM', $2, 'OPENING_EQUITY')
     ON CONFLICT (user_id, system_code, currency) WHERE system_code IS NOT NULL DO NOTHING
     RETURNING id::text AS id`,
    [userId, currency],
  );
  const created = inserted.rows[0]?.id;
  if (created !== undefined) return created;
  const existing = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM ledger_accounts
      WHERE user_id = $1 AND system_code = 'OPENING_EQUITY' AND currency = $2`,
    [userId, currency],
  );
  const id = existing.rows[0]?.id;
  if (id === undefined) throw new Error('opening equity ledger account is missing');
  return id;
}

export async function findLiveOpeningBalance(
  client: PoolClient,
  userId: string,
  accountLedgerId: string,
): Promise<LiveOpeningBalance | null> {
  const result = await client.query<{ id: string; effective_date: string }>(
    `SELECT t.id::text AS id, to_char(t.effective_date, 'YYYY-MM-DD') AS effective_date
       FROM transactions t
       JOIN postings p ON p.transaction_id = t.id AND p.user_id = t.user_id
      WHERE t.user_id = $1
        AND t.type = 'OPENING_BALANCE'
        AND t.status = 'POSTED'
        AND p.ledger_account_id = $2
        AND NOT EXISTS (
          SELECT 1 FROM transactions r
           WHERE r.user_id = t.user_id
             AND r.original_transaction_id = t.id
             AND r.type = 'REVERSAL'
             AND r.status = 'POSTED')
      ORDER BY t.posted_at DESC, t.id DESC
      LIMIT 1`,
    [userId, accountLedgerId],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  return { id: row.id, effectiveDate: row.effective_date };
}

async function loadOriginalPostings(
  client: PoolClient,
  userId: string,
  transactionId: string,
): Promise<readonly OriginalPosting[]> {
  const result = await client.query<OriginalPosting>(
    `SELECT ledger_account_id::text AS ledger_account_id, currency::text AS currency,
            amount::text AS amount
       FROM postings
      WHERE user_id = $1 AND transaction_id = $2
      ORDER BY id`,
    [userId, transactionId],
  );
  return result.rows;
}

interface InsertOpeningBalanceInput {
  readonly userId: string;
  readonly transactionId: string;
  readonly effectiveDate: string;
  readonly accountLedgerId: string;
  readonly systemLedgerId: string;
  readonly currency: string;
  readonly accountAmount: string;
  readonly correctionId: string | null;
  readonly correctionRole: 'REPLACEMENT' | null;
}

async function insertOpeningBalanceTransaction(
  client: PoolClient,
  input: InsertOpeningBalanceInput,
): Promise<void> {
  await client.query(
    `INSERT INTO transactions
       (id, user_id, type, effective_date, correction_id, correction_role)
     VALUES ($1, $2, 'OPENING_BALANCE', $3::date, $4, $5)`,
    [
      input.transactionId,
      input.userId,
      input.effectiveDate,
      input.correctionId,
      input.correctionRole,
    ],
  );
  await client.query(
    `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
     VALUES ($1, $2, $3, $4::numeric, $5),
            ($1, $2, $6, $7::numeric, $5)`,
    [
      input.userId,
      input.transactionId,
      input.accountLedgerId,
      input.accountAmount,
      input.currency,
      input.systemLedgerId,
      negateMoney(input.accountAmount),
    ],
  );
  await client.query(
    `UPDATE transactions SET status = 'POSTED' WHERE user_id = $1 AND id = $2`,
    [input.userId, input.transactionId],
  );
}

interface InsertReversalInput {
  readonly userId: string;
  readonly transactionId: string;
  readonly originalId: string;
  readonly effectiveDate: string;
  readonly correctionId: string | null;
  readonly correctionRole: 'REVERSAL' | null;
  readonly postings: readonly OriginalPosting[];
}

async function insertReversalTransaction(
  client: PoolClient,
  input: InsertReversalInput,
): Promise<void> {
  await client.query(
    `INSERT INTO transactions
       (id, user_id, type, effective_date, original_transaction_id, correction_id,
        correction_role)
     VALUES ($1, $2, 'REVERSAL', $3::date, $4, $5, $6)`,
    [
      input.transactionId,
      input.userId,
      input.effectiveDate,
      input.originalId,
      input.correctionId,
      input.correctionRole,
    ],
  );
  for (const posting of input.postings) {
    await client.query(
      `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
       VALUES ($1, $2, $3, $4::numeric, $5)`,
      [
        input.userId,
        input.transactionId,
        posting.ledger_account_id,
        negateMoney(posting.amount),
        posting.currency,
      ],
    );
  }
  await client.query(
    `UPDATE transactions SET status = 'POSTED' WHERE user_id = $1 AND id = $2`,
    [input.userId, input.transactionId],
  );
}

export interface PostOpeningBalanceInput {
  readonly userId: string;
  readonly accountId: string;
  readonly currency: string;
  readonly effectiveDate: string;
  // Signed account posting amount (card debt already negated); must be non-zero.
  readonly accountAmount: string;
}

// Posts a new unreversed opening balance and returns the transaction id. Accounts serialize
// posting against archive/opening-balance changes by locking the account row FOR UPDATE at the
// start of the business transaction.
export async function postOpeningBalance(
  client: PoolClient,
  input: PostOpeningBalanceInput,
): Promise<string> {
  const accountLedgerId = await loadAccountLedgerId(client, input.userId, input.accountId);
  const systemLedgerId = await getOrCreateOpeningEquityLedger(
    client,
    input.userId,
    input.currency,
  );
  const transactionId = randomUUID();
  await insertOpeningBalanceTransaction(client, {
    userId: input.userId,
    transactionId,
    effectiveDate: input.effectiveDate,
    accountLedgerId,
    systemLedgerId,
    currency: input.currency,
    accountAmount: input.accountAmount,
    correctionId: null,
    correctionRole: null,
  });
  return transactionId;
}

export interface ReverseOpeningBalanceInput {
  readonly userId: string;
  readonly originalId: string;
  readonly originalEffectiveDate: string;
}

export async function reverseOpeningBalance(
  client: PoolClient,
  input: ReverseOpeningBalanceInput,
): Promise<string> {
  const postings = await loadOriginalPostings(client, input.userId, input.originalId);
  const transactionId = randomUUID();
  await insertReversalTransaction(client, {
    userId: input.userId,
    transactionId,
    originalId: input.originalId,
    effectiveDate: input.originalEffectiveDate,
    correctionId: null,
    correctionRole: null,
    postings,
  });
  return transactionId;
}

export interface CorrectOpeningBalanceInput {
  readonly userId: string;
  readonly accountId: string;
  readonly currency: string;
  readonly originalId: string;
  readonly originalEffectiveDate: string;
  readonly newEffectiveDate: string;
  readonly newAccountAmount: string;
}

export interface CorrectionIds {
  readonly correctionId: string;
  readonly reversalId: string;
  readonly replacementId: string;
}

// Replaces a live opening balance through the correction flow: one corrections row linking the
// original, its reversal and the replacement, all posted in the caller's transaction.
export async function correctOpeningBalance(
  client: PoolClient,
  input: CorrectOpeningBalanceInput,
): Promise<CorrectionIds> {
  const accountLedgerId = await loadAccountLedgerId(client, input.userId, input.accountId);
  const systemLedgerId = await getOrCreateOpeningEquityLedger(
    client,
    input.userId,
    input.currency,
  );
  const originalPostings = await loadOriginalPostings(client, input.userId, input.originalId);
  const correctionId = randomUUID();
  const reversalId = randomUUID();
  const replacementId = randomUUID();
  await client.query(
    `INSERT INTO corrections
       (id, user_id, original_transaction_id, reversal_transaction_id, replacement_transaction_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [correctionId, input.userId, input.originalId, reversalId, replacementId],
  );
  await insertReversalTransaction(client, {
    userId: input.userId,
    transactionId: reversalId,
    originalId: input.originalId,
    effectiveDate: input.originalEffectiveDate,
    correctionId,
    correctionRole: 'REVERSAL',
    postings: originalPostings,
  });
  await insertOpeningBalanceTransaction(client, {
    userId: input.userId,
    transactionId: replacementId,
    effectiveDate: input.newEffectiveDate,
    accountLedgerId,
    systemLedgerId,
    currency: input.currency,
    accountAmount: input.newAccountAmount,
    correctionId,
    correctionRole: 'REPLACEMENT',
  });
  return { correctionId, reversalId, replacementId };
}
