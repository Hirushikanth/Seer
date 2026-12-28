// Pure builders for the export payload. The database loader lives in export.service.ts.
//
// JSON document: one UTF-8 object with a fixed key set. Money and rate values stay exact decimal
// strings from PostgreSQL numeric::text; timestamps are UTC ISO 8601; dates are YYYY-MM-DD.
// Credential material (password hashes, session/CSRF tokens, recovery-code hashes, trusted-device
// hashes) is neither selected nor represented here.
//
// "ratesUsed" selection rule (recorded for the report):
//   C = every currency that appears anywhere in the user's exported data:
//       - users.reporting_currency
//       - accounts.currency (all accounts)
//       - postings.currency (all postings of the user's posted transactions)
//       - budgets.currency (all budgets)
//       - exchange_rates.base and exchange_rates.quote of the user's own MANUAL rates
//   ratesUsed = every global fetched exchange-rate row (exchange_rates.user_id IS NULL, i.e. rows
//   visible to the user but owned by nobody) whose base AND quote both belong to C, ordered by
//   (base, quote, date, source, id).
// This is deliberately generous and deterministic: the contract lookup rule is "most recent rate
// on or before the date, manual wins a same-date tie, no inverse-pair fallback and no rate
// invention", so any global row a conversion for this user could possibly pick must have both
// currencies in C. Copying every such row (all dates and sources, both pair directions) makes
// estimate reproduction independent of later rate-table changes; the user's own manual rates are
// exported separately in "manualRates" (and are never part of ratesUsed).
import type {
  ExportDataset,
  ExportJsonDocument,
  ExportTransaction,
} from './export.types.js';

export const EXPORT_VERSION = 1;

export function collectUsedCurrencies(dataset: ExportDataset): string[] {
  const currencies = new Set<string>();
  currencies.add(dataset.user.reportingCurrency);
  for (const account of dataset.accounts) currencies.add(account.currency);
  for (const transaction of dataset.transactions) {
    for (const posting of transaction.postings) currencies.add(posting.currency);
  }
  for (const budget of dataset.budgets) currencies.add(budget.currency);
  for (const rate of dataset.manualRates) {
    currencies.add(rate.base);
    currencies.add(rate.quote);
  }
  return [...currencies].sort();
}

export function buildExportJson(dataset: ExportDataset): ExportJsonDocument {
  const transactions: ExportTransaction[] = dataset.transactions.map((transaction) => ({
    id: transaction.id,
    type: transaction.type,
    effectiveDate: transaction.effectiveDate,
    postedAt: transaction.postedAt,
    payee: transaction.payee,
    notes: transaction.notes,
    fx: transaction.fx,
    originalTransactionId: transaction.originalTransactionId,
    reversedById: transaction.reversedById,
    correction: transaction.correction,
    tagIds: [...transaction.tagIds],
    postings: transaction.postings.map((posting) => ({
      id: posting.id,
      ledgerAccountId: posting.ledgerAccountId,
      amount: posting.amount,
      currency: posting.currency,
      accountId: posting.accountId,
      categoryId: posting.categoryId,
      systemCode: posting.systemCode,
    })),
  }));
  return {
    exportVersion: EXPORT_VERSION,
    generatedAt: dataset.generatedAt,
    user: {
      id: dataset.user.id,
      username: dataset.user.username,
      reportingCurrency: dataset.user.reportingCurrency,
      timeZone: dataset.user.timeZone,
      preferences: { ...dataset.user.preferences },
      adultAttestedAt: dataset.user.adultAttestedAt,
      termsVersion: dataset.user.termsVersion,
      privacyNoticeVersion: dataset.user.privacyNoticeVersion,
      createdAt: dataset.user.createdAt,
      deletionRequestedAt: dataset.user.deletionRequestedAt,
      deletionEffectiveAt: dataset.user.deletionEffectiveAt,
    },
    accounts: dataset.accounts.map((account) => ({
      id: account.id,
      name: account.name,
      type: account.type,
      currency: account.currency,
      status: account.status,
      description: account.description,
      withdrawalFee: account.withdrawalFee,
      creditLimit: account.creditLimit,
      dueDay: account.dueDay,
      openingBalance:
        account.openingBalance === null
          ? null
          : {
              transactionId: account.openingBalance.transactionId,
              date: account.openingBalance.date,
              amount: account.openingBalance.amount,
            },
    })),
    categories: dataset.categories.map((category) => ({
      id: category.id,
      name: category.name,
      kind: category.kind,
      parentId: category.parentId,
      archivedAt: category.archivedAt,
      systemKey: category.systemKey,
      builtIn: category.builtIn,
    })),
    tags: dataset.tags.map((tag) => ({
      id: tag.id,
      name: tag.name,
      archivedAt: tag.archivedAt,
      used: tag.used,
    })),
    drafts: dataset.drafts.map((draft) => ({
      id: draft.id,
      data: { ...draft.data },
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      expiresAt: draft.expiresAt,
    })),
    transactions,
    budgets: dataset.budgets.map((budget) => ({
      id: budget.id,
      month: budget.month,
      categoryId: budget.categoryId,
      limit: budget.limit,
      currency: budget.currency,
    })),
    manualRates: dataset.manualRates.map((rate) => ({
      id: rate.id,
      base: rate.base,
      quote: rate.quote,
      date: rate.date,
      rate: rate.rate,
      source: rate.source,
      fetchedAt: rate.fetchedAt,
    })),
    ratesUsed: dataset.ratesUsed.map((rate) => ({
      id: rate.id,
      base: rate.base,
      quote: rate.quote,
      date: rate.date,
      rate: rate.rate,
      source: rate.source,
      fetchedAt: rate.fetchedAt,
    })),
  };
}

export function serializeExportJson(dataset: ExportDataset): Buffer {
  return Buffer.from(`${JSON.stringify(buildExportJson(dataset), null, 2)}\n`, 'utf8');
}
