# Idempotency module (contract section 5)

Server-owned scopes, request hashing, the `@Idempotent(scope)` guard/interceptor pair, the
in-transaction recording helper, and the 4xx business-failure recording path for the 28 starred
operations.

## Lane pattern

```ts
import {
  IDEMPOTENCY_SCOPES,
  IdempotencyModule,
  Idempotent,
  recordIdempotencySuccess,
  requireIdempotencyContext,
  type IdempotencyRequestContext,
} from '../idempotency/index.js';

@Module({ imports: [IdempotencyModule], controllers: [AccountsController], providers: [AccountsService] })
export class LedgerModule {}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Post()
  @HttpCode(201)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE)
  create(@Body() body: unknown, @Req() req: SessionHttpRequest): Promise<Account> {
    return this.accounts.create(requireIdempotencyContext(req), req.auth!.user.id, body);
  }
}

// AccountsService: inside the SAME app_user transaction as all business writes and audit rows,
// call recordIdempotencySuccess as the LAST SQL statement, with the exact response object the
// controller returns (the helper canonicalizes it and stores it in idempotency_keys):
await this.db.withUserTx(userId, async (client) => {
  // ...insert/update rows, audit events...
  await recordIdempotencySuccess(client, context, {
    status: 201,
    body: accountDto,
    resourceId: accountDto.id,
  });
});
return accountDto;
```

Rules for callers:

- `@Idempotent(scope)` also applies `SessionGuard`, so do not add a second `@UseGuards(SessionGuard)`
  on that method. The controller module must import `IdempotencyModule` so the guards/interceptor
  resolve.
- Pass the exact `IdempotencyRequestContext` from `requireIdempotencyContext(req)` to the service
  and to `recordIdempotencySuccess`; do not clone it (the interceptor uses a WeakMap keyed by the
  object to retrieve the canonical body stored by the helper).
- The `status` passed to the helper must match the route's `@HttpCode(...)` (201/200/204).
  For 204 pass `{ status: 204 }` (body omitted or null); `response_body` is stored as NULL.
- `body` must be a JSON object (not an array/null) with integer numbers only; money/rates/timestamps
  are strings per the contract. Non-integer numbers throw `JsonCanonicalizeError` (request bodies
  are rejected by the guard as 422 `VALIDATION_FAILED`).
- The stored body must pass `pg_column_size(jsonb) <= 16384`. An oversized response throws
  `IdempotencyRecordError('RESPONSE_TOO_LARGE')`, rolls the business transaction back, and becomes
  500 `INTERNAL_ERROR` (no 4xx code exists for an oversized server response).
- The service builds the response object and calls the helper as the last statement of the
  business transaction; the interceptor sends the stored canonical string for both the original
  response and replay so the body is byte-identical.

## Protocol behaviour

- Missing `Idempotency-Key` → 400 `IDEMPOTENCY_KEY_REQUIRED`; not matching
  `^[A-Za-z0-9_-]{16,128}$` → 400 `INVALID_IDEMPOTENCY_KEY`.
- Pre-check lookup runs under `app_user` before controller work: unexpired same-hash row replays
  stored status/body with `Idempotency-Replayed: true` and `Cache-Control: no-store`; different
  hash → 409 `IDEMPOTENCY_KEY_REUSED`; expired row is deleted before reusing the key.
- 2xx outcomes are recorded inside the business transaction (atomic with the change). A primary
  key conflict rolls back the business transaction; the interceptor reads the winner row and
  replays it (or returns 409 if the hash differs).
- 4xx business failures (mapped `SeerError` outcomes, including validation failures) are recorded
  as the canonical error envelope in a small separate `app_user` transaction after the business
  transaction rolls back. The stored envelope keeps its original `error.requestId`; replay repeats
  that request ID in `X-Request-Id` so the body/header invariant holds and the body stays
  byte-identical.
- 5xx/unexpected failures and rolled-back transactions leave no row. After any transaction
  failure the interceptor looks the key up once more before returning the error.
- Request hash: `SHA-256(UTF-8(UPPERCASE_METHOD + "\n" + exact_path + "\n" + canonical_body))`
  with RFC 8785 canonical JSON; absent body contributes zero bytes (distinct from `{}`).
- Keys expire after 7 days (row defaults + explicit `now(), now() + interval '7 days'` satisfy
  `idempotency_expiry_rule`).
- Sending `Idempotency-Key` to an endpoint without `@Idempotent` is ignored: it is never read,
  stored or replayed. The contract has no error code for a key on a non-starred endpoint and only
  defines missing/malformed-key errors for starred endpoints; ignoring avoids mislabeling it with
  another catalogue code and ensures secrets are never stored in replayable responses.
