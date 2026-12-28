import { createHash } from 'node:crypto';
import { JsonCanonicalizeError } from '../common/json-canonicalize.js';
import {
  ALL_IDEMPOTENCY_SCOPES,
  IDEMPOTENCY_SCOPES,
  computeRequestHash,
  computeRequestHashFromRequest,
  isIdempotencyScope,
  type RequestWithIdempotencyPath,
} from '../idempotency/index.js';

describe('idempotency request hash and scopes', () => {
  it('registers exactly the 28 contract scopes with unique server-owned names', () => {
    expect(ALL_IDEMPOTENCY_SCOPES).toHaveLength(28);
    expect(new Set(ALL_IDEMPOTENCY_SCOPES).size).toBe(28);
    expect([...ALL_IDEMPOTENCY_SCOPES].sort()).toEqual(
      [
        'accounts.create',
        'accounts.update',
        'accounts.delete',
        'accounts.archive',
        'accounts.unarchive',
        'accounts.opening_balance.update',
        'categories.create',
        'categories.update',
        'categories.delete',
        'categories.archive',
        'categories.unarchive',
        'tags.create',
        'tags.update',
        'tags.delete',
        'tags.archive',
        'tags.unarchive',
        'transaction_drafts.create',
        'transaction_drafts.replace',
        'transaction_drafts.delete',
        'transaction_drafts.post',
        'transactions.create',
        'transactions.reverse',
        'transactions.correct',
        'budgets.create',
        'budgets.update',
        'budgets.delete',
        'rates.manual.create',
        'rates.manual.delete',
      ].sort(),
    );
    expect(isIdempotencyScope(IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE)).toBe(true);
    expect(isIdempotencyScope('transactions.reconcile')).toBe(false);
  });

  it('hashes SHA-256 over uppercase method, exact path and canonical body', () => {
    const hash = computeRequestHash({
      method: 'post',
      path: '/api/v1/accounts',
      body: { b: 1, a: 2 },
    });
    expect(hash).toHaveLength(32);
    const expected = createHash('sha256')
      .update('POST\n/api/v1/accounts\n{"a":2,"b":1}', 'utf8')
      .digest();
    expect(hash.equals(expected)).toBe(true);

    // Method case and body key order/whitespace do not change the hash.
    expect(
      computeRequestHash({ method: 'POST', path: '/api/v1/accounts', body: { a: 2, b: 1 } }).equals(
        hash,
      ),
    ).toBe(true);
    // A different exact path, including a trailing slash, changes the hash.
    expect(
      computeRequestHash({ method: 'POST', path: '/api/v1/accounts/', body: { a: 2, b: 1 } }).equals(
        hash,
      ),
    ).toBe(false);
    // Array order is preserved.
    expect(
      computeRequestHash({ method: 'POST', path: '/x', body: [1, 2] }).equals(
        computeRequestHash({ method: 'POST', path: '/x', body: [2, 1] }),
      ),
    ).toBe(false);
  });

  it('hashes an absent body as zero bytes, distinct from an empty object', () => {
    const absent = computeRequestHash({ method: 'POST', path: '/api/v1/accounts/1/archive' });
    const expected = createHash('sha256')
      .update('POST\n/api/v1/accounts/1/archive\n', 'utf8')
      .digest();
    expect(absent.equals(expected)).toBe(true);
    const emptyObject = computeRequestHash({
      method: 'POST',
      path: '/api/v1/accounts/1/archive',
      body: {},
    });
    expect(emptyObject.equals(absent)).toBe(false);
  });

  it('uses the middleware hasJsonBody marker to distinguish absent body from {}', () => {
    const base = {
      method: 'POST',
      headers: {},
      url: '/api/v1/accounts',
      originalUrl: '/api/v1/accounts?ignored=1',
      body: {},
    };
    const absentReq = { ...base, hasJsonBody: false } as unknown as RequestWithIdempotencyPath;
    const presentReq = { ...base, hasJsonBody: true } as unknown as RequestWithIdempotencyPath;
    expect(computeRequestHashFromRequest(absentReq).equals(computeRequestHashFromRequest(presentReq))).toBe(false);
    expect(computeRequestHashFromRequest(absentReq).equals(
      computeRequestHash({ method: 'POST', path: '/api/v1/accounts' }),
    )).toBe(true);
    expect(computeRequestHashFromRequest(presentReq).equals(
      computeRequestHash({ method: 'POST', path: '/api/v1/accounts', body: {} }),
    )).toBe(true);
  });

  it('propagates typed non-integer-number errors for canonicalization callers', () => {
    expect(() =>
      computeRequestHash({ method: 'POST', path: '/x', body: { amount: 1.5 } }),
    ).toThrow(JsonCanonicalizeError);
  });
});
