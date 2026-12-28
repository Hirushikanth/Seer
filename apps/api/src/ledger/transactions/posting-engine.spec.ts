import type { QueryResult, QueryResultRow } from 'pg';
import type { QueryExecutor } from '../../db/index.js';
import { PostingEngine } from './posting-engine.js';
import type { ValidatedPostingInput } from './transactions.types.js';

interface RecordedQuery {
  text: string;
  values: unknown[] | undefined;
}

function result<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as QueryResult<R>;
}

function fakeExecutor(queries: RecordedQuery[], ledgerIds: string[]): QueryExecutor {
  let ledgerIndex = 0;
  return {
    query: async <R extends QueryResultRow>(text: string, values?: unknown[]) => {
      queries.push({ text, values });
      if (text.includes('INSERT INTO ledger_accounts')) return result<R>([]);
      if (text.includes('SELECT id::text AS id FROM ledger_accounts')) {
        const id = ledgerIds[ledgerIndex] ?? `ledger-${String(ledgerIndex)}`;
        ledgerIndex += 1;
        return result<R>([{ id } as unknown as R]);
      }
      if (text.includes("UPDATE transactions") && text.includes('RETURNING posted_at')) {
        return result<R>([{ posted_at: new Date('2026-01-15T10:00:00.000Z') } as unknown as R]);
      }
      return result<R>([]);
    },
  };
}

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CATEGORY_ID = '33333333-3333-4333-8333-333333333333';
const TAG_ID = '44444444-4444-4444-8444-444444444444';

describe('PostingEngine.postValidatedEntry', () => {
  it('inserts DRAFT transaction, postings, tags and posts with the template guards', async () => {
    const queries: RecordedQuery[] = [];
    const engine = new PostingEngine();
    const input: ValidatedPostingInput = {
      id: undefined,
      type: 'EXPENSE',
      effectiveDate: '2026-01-15',
      payee: 'Cafe',
      notes: null,
      tagIds: [TAG_ID],
      originalTransactionId: null,
      fx: null,
      postings: [
        {
          target: { kind: 'ACCOUNT', accountId: ACCOUNT_ID },
          currency: 'LKR',
          amount: '-10.00',
        },
        {
          target: { kind: 'CATEGORY', categoryId: CATEGORY_ID },
          currency: 'LKR',
          amount: '10.00',
        },
      ],
      correction: null,
    };
    const posted = await engine.postValidatedEntry(
      fakeExecutor(queries, ['account-ledger', 'category-ledger']),
      USER_ID,
      input,
    );
    expect(posted.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(posted.postedAt.toISOString()).toBe('2026-01-15T10:00:00.000Z');
    const statements = queries.map((query) => query.text);
    expect(statements[0]).toContain('INSERT INTO transactions');
    expect(statements[0]).toContain("'DRAFT'");
    expect(statements.some((text) => text.includes('SELECT id::text AS id FROM ledger_accounts'))).toBe(
      true,
    );
    expect(statements.filter((text) => text.includes('INSERT INTO postings'))).toHaveLength(2);
    expect(statements.filter((text) => text.includes('INSERT INTO ledger_accounts'))).toHaveLength(1);
    const tagIndex = statements.findIndex((text) => text.includes('INSERT INTO transaction_tags'));
    const postIndex = statements.findIndex(
      (text) => text.includes("UPDATE transactions") && text.includes('RETURNING posted_at'),
    );
    expect(tagIndex).toBeGreaterThan(0);
    expect(postIndex).toBe(statements.length - 1);
    const postedUpdate = queries[postIndex];
    expect(postedUpdate?.values).toEqual([USER_ID, posted.id]);
  });

  it('resolves system clearing ledger accounts and uses pre-generated ids for corrections', async () => {
    const queries: RecordedQuery[] = [];
    const engine = new PostingEngine();
    const fixedId = '55555555-5555-4555-8555-555555555555';
    const input: ValidatedPostingInput = {
      id: fixedId,
      type: 'TRANSFER',
      effectiveDate: '2026-01-15',
      payee: null,
      notes: null,
      tagIds: [],
      originalTransactionId: null,
      fx: { rate: '2', rateDate: '2026-01-15', source: 'MANUAL' },
      postings: [
        {
          target: { kind: 'SYSTEM', systemCode: 'FX_CLEARING' },
          currency: 'LKR',
          amount: '100.00',
        },
      ],
      correction: { id: '66666666-6666-4666-8666-666666666666', role: 'REPLACEMENT' },
    };
    const posted = await engine.postValidatedEntry(
      fakeExecutor(queries, ['system-lkr']),
      USER_ID,
      input,
    );
    expect(posted.id).toBe(fixedId);
    const insert = queries[0];
    expect(insert?.values?.[0]).toBe(fixedId);
    expect(insert?.values?.[7]).toBe('2');
    expect(insert?.values?.[8]).toBe('2026-01-15');
    expect(insert?.values?.[9]).toBe('MANUAL');
    expect(insert?.values?.[10]).toBe('66666666-6666-4666-8666-666666666666');
    expect(insert?.values?.[11]).toBe('REPLACEMENT');
    expect(queries.some((query) => query.text.includes("'SYSTEM'"))).toBe(true);
    expect(queries.some((query) => query.text.includes('INSERT INTO transaction_tags'))).toBe(false);
  });

  it('uses original ledger account ids directly for reversal postings without resolving', async () => {
    const queries: RecordedQuery[] = [];
    const engine = new PostingEngine();
    const input: ValidatedPostingInput = {
      id: undefined,
      type: 'REVERSAL',
      effectiveDate: '2026-01-15',
      payee: null,
      notes: null,
      tagIds: [],
      originalTransactionId: '77777777-7777-4777-8777-777777777777',
      fx: null,
      postings: [
        {
          target: { kind: 'LEDGER', ledgerAccountId: '88888888-8888-4888-8888-888888888888' },
          currency: 'LKR',
          amount: '-5.00',
        },
        {
          target: { kind: 'LEDGER', ledgerAccountId: '99999999-9999-4999-8999-999999999999' },
          currency: 'LKR',
          amount: '5.00',
        },
      ],
      correction: null,
    };
    await engine.postValidatedEntry(fakeExecutor(queries, []), USER_ID, input);
    expect(
      queries.some((query) => query.text.includes('SELECT id::text AS id FROM ledger_accounts')),
    ).toBe(false);
    const postingInserts = queries.filter((query) => query.text.includes('INSERT INTO postings'));
    expect(postingInserts.map((query) => query.values?.[2])).toEqual([
      '88888888-8888-4888-8888-888888888888',
      '99999999-9999-4999-8999-999999999999',
    ]);
  });
});
