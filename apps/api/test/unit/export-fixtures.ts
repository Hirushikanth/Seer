import type { ExportDataset } from '../../src/export/export.types.js';

// Deterministic sample export dataset used by the export builder unit tests.
export function sampleExportDataset(): ExportDataset {
  return {
    generatedAt: '2026-12-29T10:00:00.000Z',
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'Sample_User',
      reportingCurrency: 'LKR',
      timeZone: 'Asia/Colombo',
      preferences: { theme: 'dark', dateFormat: 'YYYY-MM-DD' },
      adultAttestedAt: '2026-01-01T00:00:00.000Z',
      termsVersion: 'terms-1',
      privacyNoticeVersion: 'privacy-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      deletionRequestedAt: null,
      deletionEffectiveAt: null,
    },
    accounts: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: '=Cash Account',
        type: 'CASH',
        currency: 'LKR',
        status: 'ACTIVE',
        description: '-Primary cash, with "quotes"',
        withdrawalFee: null,
        creditLimit: null,
        dueDay: null,
        openingBalance: {
          transactionId: '33333333-3333-4333-8333-333333333333',
          date: '2025-01-01',
          amount: '-12.00',
        },
      },
    ],
    categories: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Food',
        kind: 'EXPENSE',
        parentId: null,
        archivedAt: null,
        systemKey: 'expense_food',
        builtIn: true,
      },
    ],
    tags: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        name: '@tag',
        archivedAt: null,
        used: true,
      },
    ],
    drafts: [
      {
        id: '66666666-6666-4666-8666-666666666666',
        data: { type: 'EXPENSE', payee: '=Draft Payee', amount: '12.50' },
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-02T00:00:00.000Z',
        expiresAt: '2026-05-03T00:00:00.000Z',
      },
    ],
    transactions: [
      {
        id: '77777777-7777-4777-8777-777777777777',
        type: 'EXPENSE',
        effectiveDate: '2025-02-10',
        postedAt: '2025-02-10T12:00:00.000Z',
        payee: '=SUM(A1)',
        notes: '+cmd|calc\tand carriage\rreturn',
        fx: { rate: '305.5', rateDate: '2025-02-01', source: 'MANUAL' },
        originalTransactionId: null,
        reversedById: null,
        correction: null,
        tagIds: ['55555555-5555-4555-8555-555555555555'],
        postings: [
          {
            id: '10',
            ledgerAccountId: '88888888-8888-4888-8888-888888888888',
            amount: '-12.00',
            currency: 'LKR',
            accountId: '22222222-2222-4222-8222-222222222222',
            categoryId: null,
            systemCode: null,
          },
          {
            id: '11',
            ledgerAccountId: '99999999-9999-4999-8999-999999999999',
            amount: '12.00',
            currency: 'LKR',
            accountId: null,
            categoryId: '44444444-4444-4444-8444-444444444444',
            systemCode: null,
          },
        ],
      },
    ],
    budgets: [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        month: '2025-02-01',
        categoryId: '44444444-4444-4444-8444-444444444444',
        limit: '500.00',
        currency: 'LKR',
      },
    ],
    manualRates: [
      {
        id: '20',
        base: 'USD',
        quote: 'LKR',
        date: '2025-02-01',
        rate: '305.5',
        source: 'MANUAL',
        fetchedAt: '2026-02-01T00:00:00.000Z',
      },
    ],
    ratesUsed: [
      {
        id: '30',
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-01',
        rate: '300.1234',
        source: 'FRANKFURTER',
        fetchedAt: '2025-01-02T00:00:00.000Z',
      },
      {
        id: '31',
        base: 'LKR',
        quote: 'USD',
        date: '2025-01-01',
        rate: '0.003333',
        source: 'FRANKFURTER',
        fetchedAt: '2025-01-02T00:00:00.000Z',
      },
    ],
  };
}
