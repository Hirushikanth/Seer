import { randomUUID } from 'node:crypto';
import type { QueryResult, QueryResultRow } from 'pg';
import type { QueryExecutor } from '../db/database-pools.js';
import {
  LEDGER_AUDIT_EVENT_TYPES,
  SEEDED_AUDIT_EVENT_TYPES,
  writeLedgerAudit,
} from './index.js';

interface RecordedQuery {
  text: string;
  values: unknown[] | undefined;
}

function recordingExecutor(queries: RecordedQuery[]): QueryExecutor {
  return {
    query: async <R extends QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<R>> => {
      queries.push({ text, values });
      return {
        rows: [],
        rowCount: 1,
        command: 'INSERT',
        oid: 0,
        fields: [],
      } as QueryResult<R>;
    },
  };
}

describe('ledger audit helper', () => {
  it('exposes only registered ledger/budget/rate event type pairs', () => {
    const values = Object.values(LEDGER_AUDIT_EVENT_TYPES);
    expect(values).toHaveLength(24);
    for (const event of values) {
      expect(SEEDED_AUDIT_EVENT_TYPES[event.action]).toBe(event.targetType);
    }
    expect(LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_CREATE).toEqual({
      action: 'ledger.account.create',
      targetType: 'account',
    });
    expect(LEDGER_AUDIT_EVENT_TYPES.TRANSACTION_REFUND).toEqual({
      action: 'ledger.transaction.refund',
      targetType: 'transaction',
    });
    expect(LEDGER_AUDIT_EVENT_TYPES.RATE_MANUAL_CREATE).toEqual({
      action: 'rate.manual.create',
      targetType: 'exchange_rate',
    });
  });

  it('writes an audit row on the caller transaction with allow-listed metadata', async () => {
    const queries: RecordedQuery[] = [];
    const requestId = randomUUID();
    const actorId = randomUUID();
    const targetId = randomUUID();
    await writeLedgerAudit(recordingExecutor(queries), {
      event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_CREATE,
      actorId,
      targetId,
      requestId,
      metadata: { reason_code: 'ACCOUNT_CREATED', scope: 'accounts.create', count: 1 },
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.text).toContain('INSERT INTO audit_events');
    expect(queries[0]?.values).toEqual([
      actorId,
      'ledger.account.create',
      'account',
      targetId,
      'SUCCESS',
      requestId,
      null,
      JSON.stringify({
        reason_code: 'ACCOUNT_CREATED',
        scope: 'accounts.create',
        count: 1,
      }),
    ]);
  });

  it('rejects unregistered event pairs and disallowed metadata before querying', async () => {
    const queries: RecordedQuery[] = [];
    const executor = recordingExecutor(queries);
    await expect(
      writeLedgerAudit(executor, {
        event: { action: 'ledger.account.unarchive', targetType: 'account' } as never,
        actorId: randomUUID(),
        targetId: randomUUID(),
        requestId: randomUUID(),
      }),
    ).rejects.toThrow(/Unregistered ledger audit event/);
    await expect(
      writeLedgerAudit(executor, {
        event: LEDGER_AUDIT_EVENT_TYPES.TAG_CREATE,
        actorId: randomUUID(),
        targetId: randomUUID(),
        requestId: randomUUID(),
        metadata: { payee: 'free text' } as never,
      }),
    ).rejects.toThrow(/not allow-listed/);
    expect(queries).toHaveLength(0);
  });
});
