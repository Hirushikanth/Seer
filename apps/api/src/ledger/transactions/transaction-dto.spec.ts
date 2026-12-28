import type { QueryResult, QueryResultRow } from 'pg';
import type { QueryExecutor } from '../../db/index.js';
import { computeAccountWarnings } from './transaction-dto.js';

function result<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as QueryResult<R>;
}

function warningExecutor(
  accounts: Record<string, unknown>[],
  balances: Record<string, unknown>[],
): QueryExecutor {
  return {
    query: async <R extends QueryResultRow>(text: string) => {
      if (text.includes('FROM accounts')) return result<R>(accounts as R[]);
      if (text.includes('FROM ledger_accounts')) return result<R>(balances as R[]);
      return result<R>([]);
    },
  };
}

describe('computeAccountWarnings', () => {
  it('reports negative balances and card warnings in canonical order', async () => {
    const warnings = await computeAccountWarnings(
      warningExecutor(
        [
          { id: 'a', type: 'CASH', credit_limit: null },
          { id: 'b', type: 'BANK', credit_limit: null },
          { id: 'c', type: 'CARD', credit_limit: '1000.00' },
          { id: 'd', type: 'EWALLET', credit_limit: null },
        ],
        [
          { account_id: 'a', balance: '-1.00' },
          { account_id: 'b', balance: '0.00' },
          { account_id: 'c', balance: '-1500.00' },
          { account_id: 'd', balance: '5.00' },
        ],
      ),
      'user',
      ['a', 'b', 'c', 'd'],
    );
    expect(warnings).toEqual(['NEGATIVE_BALANCE', 'OVER_CREDIT_LIMIT']);
  });

  it('reports overpaid cards and omits warnings within limits', async () => {
    const overpaid = await computeAccountWarnings(
      warningExecutor(
        [{ id: 'card', type: 'CARD', credit_limit: null }],
        [{ account_id: 'card', balance: '25.00' }],
      ),
      'user',
      ['card'],
    );
    expect(overpaid).toEqual(['CARD_OVERPAID']);

    const clean = await computeAccountWarnings(
      warningExecutor(
        [{ id: 'card', type: 'CARD', credit_limit: '1000.00' }],
        [{ account_id: 'card', balance: '-1000.00' }],
      ),
      'user',
      ['card'],
    );
    expect(clean).toEqual([]);

    expect(await computeAccountWarnings(warningExecutor([], []), 'user', [])).toEqual([]);
  });
});
