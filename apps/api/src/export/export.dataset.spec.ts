import { sampleExportDataset } from '../../test/unit/export-fixtures.js';
import {
  buildExportJson,
  collectUsedCurrencies,
  EXPORT_VERSION,
  serializeExportJson,
} from './export.dataset.js';

function collectKeys(value: unknown, keys: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
}

describe('export JSON document', () => {
  it('has the exact top-level key set and export version', () => {
    const doc = buildExportJson(sampleExportDataset());
    expect(Object.keys(doc).sort()).toEqual([
      'accounts',
      'budgets',
      'categories',
      'drafts',
      'exportVersion',
      'generatedAt',
      'manualRates',
      'ratesUsed',
      'tags',
      'transactions',
      'user',
    ]);
    expect(doc.exportVersion).toBe(EXPORT_VERSION);
    expect(doc.generatedAt).toBe('2026-12-29T10:00:00.000Z');
  });

  it('has exact entity key sets for user, account, category, tag, draft, transaction, posting, budget and rate', () => {
    const doc = buildExportJson(sampleExportDataset());
    expect(Object.keys(doc.user).sort()).toEqual([
      'adultAttestedAt',
      'createdAt',
      'deletionEffectiveAt',
      'deletionRequestedAt',
      'id',
      'preferences',
      'privacyNoticeVersion',
      'reportingCurrency',
      'termsVersion',
      'timeZone',
      'username',
    ]);
    expect(Object.keys(doc.accounts[0] ?? {}).sort()).toEqual([
      'creditLimit',
      'currency',
      'description',
      'dueDay',
      'id',
      'name',
      'openingBalance',
      'status',
      'type',
      'withdrawalFee',
    ]);
    expect(Object.keys(doc.accounts[0]?.openingBalance ?? {}).sort()).toEqual([
      'amount',
      'date',
      'transactionId',
    ]);
    expect(Object.keys(doc.categories[0] ?? {}).sort()).toEqual([
      'archivedAt',
      'builtIn',
      'id',
      'kind',
      'name',
      'parentId',
      'systemKey',
    ]);
    expect(Object.keys(doc.tags[0] ?? {}).sort()).toEqual([
      'archivedAt',
      'id',
      'name',
      'used',
    ]);
    expect(Object.keys(doc.drafts[0] ?? {}).sort()).toEqual([
      'createdAt',
      'data',
      'expiresAt',
      'id',
      'updatedAt',
    ]);
    expect(Object.keys(doc.transactions[0] ?? {}).sort()).toEqual([
      'correction',
      'effectiveDate',
      'fx',
      'id',
      'notes',
      'originalTransactionId',
      'payee',
      'postedAt',
      'postings',
      'reversedById',
      'tagIds',
      'type',
    ]);
    expect(Object.keys(doc.transactions[0]?.postings[0] ?? {}).sort()).toEqual([
      'accountId',
      'amount',
      'categoryId',
      'currency',
      'id',
      'ledgerAccountId',
      'systemCode',
    ]);
    expect(Object.keys(doc.budgets[0] ?? {}).sort()).toEqual([
      'categoryId',
      'currency',
      'id',
      'limit',
      'month',
    ]);
    expect(Object.keys(doc.manualRates[0] ?? {}).sort()).toEqual([
      'base',
      'date',
      'fetchedAt',
      'id',
      'quote',
      'rate',
      'source',
    ]);
    expect(Object.keys(doc.ratesUsed[0] ?? {}).sort()).toEqual([
      'base',
      'date',
      'fetchedAt',
      'id',
      'quote',
      'rate',
      'source',
    ]);
  });

  it('contains no credential or session material anywhere in keys or serialized values', () => {
    const doc = buildExportJson(sampleExportDataset());
    const keys = new Set<string>();
    collectKeys(doc, keys);
    const forbidden = /password|passwd|hash|token|secret|csrf|recovery|credential|salt|session/i;
    for (const key of keys) {
      expect(key).not.toMatch(forbidden);
    }
    const serialized = serializeExportJson(sampleExportDataset()).toString('utf8');
    expect(serialized).not.toMatch(/password_hash|token_hash|csrf_token_hash|code_hash/);
    expect(serialized).not.toContain('$argon2');
  });

  it('keeps money and rates as exact decimal strings and never coerces them to numbers', () => {
    const doc = buildExportJson(sampleExportDataset());
    expect(typeof doc.accounts[0]?.openingBalance?.amount).toBe('string');
    expect(doc.accounts[0]?.openingBalance?.amount).toBe('-12.00');
    expect(doc.transactions[0]?.postings.map((posting) => posting.amount)).toEqual([
      '-12.00',
      '12.00',
    ]);
    expect(doc.budgets[0]?.limit).toBe('500.00');
    expect(doc.manualRates[0]?.rate).toBe('305.5');
    expect(doc.ratesUsed.map((rate) => rate.rate)).toEqual(['300.1234', '0.003333']);
    const serialized = serializeExportJson(sampleExportDataset()).toString('utf8');
    expect(serialized).toContain('"-12.00"');
    expect(serialized.endsWith('\n')).toBe(true);
    expect(JSON.parse(serialized)).toEqual(doc);
  });

  it('sorts and de-duplicates the currencies used by the exported data', () => {
    const dataset = sampleExportDataset();
    expect(collectUsedCurrencies(dataset)).toEqual(['LKR', 'USD']);
    dataset.budgets.push({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      month: '2025-03-01',
      categoryId: null,
      limit: '10.00',
      currency: 'EUR',
    });
    dataset.manualRates.push({
      id: '21',
      base: 'GBP',
      quote: 'JPY',
      date: '2025-03-01',
      rate: '200',
      source: 'MANUAL',
      fetchedAt: '2026-03-01T00:00:00.000Z',
    });
    expect(collectUsedCurrencies(dataset)).toEqual(['EUR', 'GBP', 'JPY', 'LKR', 'USD']);
  });
});
