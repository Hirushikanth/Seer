import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Injectable,
  Post,
  Req,
  Module,
  type INestApplication,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { SeerError } from '../../src/common/errors/index.js';
import { installPlatformKernel } from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import { DatabasePools } from '../../src/db/index.js';
import {
  IDEMPOTENCY_SCOPES,
  IdempotencyModule,
  Idempotent,
  computeRequestHash,
  recordIdempotencySuccess,
  requireIdempotencyContext,
  type IdempotencyRequestContext,
  type IdempotentHttpRequest,
} from '../../src/idempotency/index.js';
import { uniqueSuffix, withOwnerClient } from './helpers.js';
import { integrationApiConfig, prepareDatabaseEnv } from './identity-helpers.js';
import {
  generateIdempotencyKey,
  idempotentRequest,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerClient,
} from './ledger-helpers.js';

interface FixtureBody {
  label?: string;
  fail?: 'seer' | 'throw';
  delayMs?: number;
  pad?: number;
}

function parseFixtureBody(body: unknown): FixtureBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return {};
  return body as FixtureBody;
}

@Injectable()
class FixtureService implements OnModuleDestroy {
  private pools: DatabasePools | undefined;

  private getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
  }

  async onModuleDestroy(): Promise<void> {
    const pools = this.pools;
    this.pools = undefined;
    if (pools) await pools.end();
  }

  async create(
    context: IdempotencyRequestContext,
    body: FixtureBody,
  ): Promise<Record<string, unknown>> {
    return this.getPools().withUserTx(context.userId, async (client) => {
      const delayMs = body.delayMs ?? 0;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO tags (user_id, name) VALUES ($1, $2) RETURNING id::text AS id',
        [context.userId, `fx_${uniqueSuffix()}`],
      );
      const tagId = inserted.rows[0]?.id;
      if (!tagId) throw new Error('fixture tag insert failed');
      if (body.fail === 'seer') {
        throw new SeerError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
          fields: [{ path: 'label', code: 'INVALID_FORMAT', message: 'Enter a valid label.' }],
        });
      }
      if (body.fail === 'throw') {
        throw new Error('fixture unexpected failure');
      }
      const response: Record<string, unknown> = {
        tagId,
        label: body.label ?? 'item',
      };
      if (typeof body.pad === 'number' && body.pad > 0) {
        response['pad'] = 'x'.repeat(body.pad);
      }
      await recordIdempotencySuccess(client, context, {
        status: 201,
        body: response,
        resourceId: tagId,
      });
      return response;
    });
  }

  async remove(context: IdempotencyRequestContext): Promise<void> {
    await this.getPools().withUserTx(context.userId, async (client) => {
      await recordIdempotencySuccess(client, context, { status: 204 });
    });
  }
}

@Controller('fixture')
class FixtureController {
  calls = 0;

  constructor(private readonly fixtures: FixtureService) {}

  @Post('create')
  @HttpCode(201)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: IdempotentHttpRequest,
  ): Promise<Record<string, unknown>> {
    this.calls += 1;
    return this.fixtures.create(requireIdempotencyContext(req), parseFixtureBody(body));
  }

  @Post('other-scope')
  @HttpCode(201)
  @Idempotent(IDEMPOTENCY_SCOPES.BUDGETS_CREATE)
  otherScope(
    @Body() body: unknown,
    @Req() req: IdempotentHttpRequest,
  ): Promise<Record<string, unknown>> {
    this.calls += 1;
    return this.fixtures.create(requireIdempotencyContext(req), parseFixtureBody(body));
  }

  @Delete('item')
  @HttpCode(204)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_DELETE)
  remove(@Req() req: IdempotentHttpRequest): Promise<void> {
    this.calls += 1;
    return this.fixtures.remove(requireIdempotencyContext(req));
  }
}

@Module({
  imports: [IdempotencyModule],
  controllers: [FixtureController],
  providers: [FixtureService],
})
class FixtureModule {}

interface IdempotencyRow {
  scope: string;
  key: string;
  request_hash: Buffer;
  response_status: number;
  response_body: unknown;
  resource_id: string | null;
  expires_at: Date;
  created_at: Date;
  expiry_ok: boolean;
}

async function readIdempotencyRows(userId: string): Promise<IdempotencyRow[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<IdempotencyRow>(
      `SELECT scope, key, request_hash, response_status, response_body,
              resource_id::text AS resource_id, created_at, expires_at,
              (expires_at = created_at + interval '7 days') AS expiry_ok
         FROM idempotency_keys WHERE user_id = $1
        ORDER BY created_at, scope`,
      [userId],
    );
    return result.rows;
  });
}

async function countUserTags(userId: string): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM tags WHERE user_id = $1 AND name LIKE 'fx_%'`,
      [userId],
    );
    return result.rows[0]?.count ?? 0;
  });
}

describe('idempotency protocol (PostgreSQL 16, booted Nest app)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let controller: FixtureController;

  beforeAll(async () => {
    prepareDatabaseEnv();
    config = integrationApiConfig();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, FixtureModule],
    })
      .overrideProvider(AppConfig)
      .useValue({ get: () => config })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    installPlatformKernel(app, { appOrigin: config.appOrigin });
    await app.init();
    server = app.getHttpServer() as Server;
    controller = app.get(FixtureController);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
    controller.calls = 0;
  });

  async function signupClient(): Promise<LedgerClient> {
    const user = await signupLedgerUser({ server, config });
    return user.client;
  }

  it('requires a syntactically valid Idempotency-Key before any work', async () => {
    const client = await signupClient();
    const missing = await client.post('/api/v1/fixture/create', { label: 'missing' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(controller.calls).toBe(0);

    for (const key of ['short', 'a'.repeat(15), 'a'.repeat(129), 'bad key!bad key!bad', '+'.repeat(16)]) {
      const malformed = await client.post(
        '/api/v1/fixture/create',
        { label: 'bad' },
        { idempotencyKey: key },
      );
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');
    }
    expect(controller.calls).toBe(0);
    expect(await countUserTags(client.userId)).toBe(0);
    expect(await readIdempotencyRows(client.userId)).toHaveLength(0);

    // 16 and 128 characters are accepted.
    const key16 = 'a'.repeat(16);
    const ok16 = await client.post(
      '/api/v1/fixture/create',
      { label: 'k16' },
      { idempotencyKey: key16 },
    );
    expect(ok16.status).toBe(201);
    const ok128 = await client.post(
      '/api/v1/fixture/create',
      { label: 'k128' },
      { idempotencyKey: 'b'.repeat(128) },
    );
    expect(ok128.status).toBe(201);
  });

  it('replays the same hash with byte-identical body, no validation and no writes', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const body = { label: 'same-hash', nested: { b: 1, a: 2 } };
    const first = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body,
    });
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');
    expect(controller.calls).toBe(1);
    expect(await countUserTags(client.userId)).toBe(1);

    // Same canonical content in differently ordered raw JSON replays identically.
    const replay = await client
      .post('/api/v1/fixture/create', undefined, { idempotencyKey: key })
      .set('Content-Type', 'application/json')
      .send('{ "nested": { "a": 2, "b": 1 }, "label": "same-hash" }');
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.headers['cache-control']).toBe('no-store');
    expect(replay.text).toBe(first.text);
    expect(controller.calls).toBe(1);
    expect(await countUserTags(client.userId)).toBe(1);

    const rows = await readIdempotencyRows(client.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scope: IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE,
      key,
      response_status: 201,
      expiry_ok: true,
    });
    expect(
      rows[0]?.request_hash.equals(
        computeRequestHash({
          method: 'POST',
          path: '/api/v1/fixture/create',
          body,
        }),
      ),
    ).toBe(true);
    expect(rows[0]?.resource_id).toBe((first.body as { tagId: string }).tagId);
  });

  it('returns 409 IDEMPOTENCY_KEY_REUSED for the same key with a different hash', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const first = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'first' },
    });
    expect(first.status).toBe(201);
    const reused = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'second' },
    });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(reused.headers['idempotency-replayed']).toBeUndefined();
    expect(controller.calls).toBe(1);
    expect(await countUserTags(client.userId)).toBe(1);
    expect(await readIdempotencyRows(client.userId)).toHaveLength(1);
  });

  it('allows the same key in another scope', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const first = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'scope-a' },
    });
    expect(first.status).toBe(201);
    const second = await idempotentRequest(client, 'POST', '/api/v1/fixture/other-scope', {
      key,
      body: { label: 'scope-b' },
    });
    expect(second.status).toBe(201);
    expect(second.headers['idempotency-replayed']).toBeUndefined();
    expect(controller.calls).toBe(2);
    expect(await countUserTags(client.userId)).toBe(2);
    const rows = await readIdempotencyRows(client.userId);
    expect(rows.map((row) => row.scope).sort()).toEqual(
      [IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE, IDEMPOTENCY_SCOPES.BUDGETS_CREATE].sort(),
    );
  });

  it('deletes an expired row before reusing the key', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const first = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'old' },
    });
    expect(first.status).toBe(201);

    await withOwnerClient(async (db) => {
      await db.query(
        `UPDATE idempotency_keys
            SET created_at = now() - interval '8 days',
                expires_at = now() - interval '1 day'
          WHERE user_id = $1 AND scope = $2 AND key = $3`,
        [client.userId, IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE, key],
      );
    });

    const reusedAfterExpiry = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'new' },
    });
    expect(reusedAfterExpiry.status).toBe(201);
    expect(reusedAfterExpiry.headers['idempotency-replayed']).toBeUndefined();
    expect(reusedAfterExpiry.body).toMatchObject({ label: 'new' });
    expect(controller.calls).toBe(2);
    const rows = await readIdempotencyRows(client.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.key).toBe(key);
    expect(rows[0]?.expiry_ok).toBe(true);
    expect(rows[0]?.expires_at.getTime()).toBeGreaterThan(Date.now());
  });

  it('replays a stored 204 with no body', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const first = await idempotentRequest(client, 'DELETE', '/api/v1/fixture/item', { key });
    expect(first.status).toBe(204);
    expect(first.text).toBe('');
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    const replay = await idempotentRequest(client, 'DELETE', '/api/v1/fixture/item', { key });
    expect(replay.status).toBe(204);
    expect(replay.text).toBe('');
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.headers['cache-control']).toBe('no-store');
    expect(controller.calls).toBe(1);

    const rows = await readIdempotencyRows(client.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.response_status).toBe(204);
    expect(rows[0]?.response_body).toBeNull();

    // An absent body hashes differently from an empty object on the same path/key.
    const withEmptyObject = await client.delete('/api/v1/fixture/item', {
      idempotencyKey: key,
      body: {},
    });
    expect(withEmptyObject.status).toBe(409);
    expect(withEmptyObject.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('resolves a concurrent same-key insert conflict by replaying the winner', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const body = { label: 'race', delayMs: 150 };
    const [first, second] = await Promise.all([
      idempotentRequest(client, 'POST', '/api/v1/fixture/create', { key, body }),
      idempotentRequest(client, 'POST', '/api/v1/fixture/create', { key, body }),
    ]);
    const responses = [first, second];
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect(first.text).toBe(second.text);
    const replayed = responses.filter(
      (response) => response.headers['idempotency-replayed'] === 'true',
    );
    expect(replayed).toHaveLength(1);
    // Both requests passed the pre-check and executed the business handler; the loser's
    // business write rolled back on the idempotency insert conflict.
    expect(controller.calls).toBe(2);
    expect(await countUserTags(client.userId)).toBe(1);
    const rows = await readIdempotencyRows(client.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.response_status).toBe(201);
    expect((first.body as { tagId: string }).tagId).toBe(
      (second.body as { tagId: string }).tagId,
    );
  });

  it('records a 4xx business failure after rollback and replays its error body', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const body = { label: 'seer-fail', fail: 'seer' };
    const first = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body,
    });
    expect(first.status).toBe(422);
    expect(first.body.error.code).toBe('VALIDATION_FAILED');
    expect(first.body.error.requestId).toBe(first.headers['x-request-id']);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(controller.calls).toBe(1);
    expect(await countUserTags(client.userId)).toBe(0);

    const rows = await readIdempotencyRows(client.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.response_status).toBe(422);
    expect(rows[0]?.response_body).toEqual(first.body);

    const replay = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body,
    });
    expect(replay.status).toBe(422);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.headers['cache-control']).toBe('no-store');
    expect(replay.text).toBe(first.text);
    expect(replay.headers['x-request-id']).toBe(
      (first.body as { error: { requestId: string } }).error.requestId,
    );
    expect(controller.calls).toBe(1);
    expect(await countUserTags(client.userId)).toBe(0);
  });

  it('leaves no row after an unexpected failure rolls back and makes the key reusable', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const failed = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'boom', fail: 'throw' },
    });
    expect(failed.status).toBe(500);
    expect(failed.body.error.code).toBe('INTERNAL_ERROR');
    expect(controller.calls).toBe(1);
    expect(await countUserTags(client.userId)).toBe(0);
    expect(await readIdempotencyRows(client.userId)).toHaveLength(0);

    // The key was not stored, so reusing it with a different request succeeds.
    const retry = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'retry' },
    });
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBeUndefined();
    expect(await countUserTags(client.userId)).toBe(1);
  });

  it('enforces the 16 KB stored response body cap and rolls back oversized responses', async () => {
    const client = await signupClient();
    const smallKey = generateIdempotencyKey();
    const small = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key: smallKey,
      body: { label: 'small', pad: 15000 },
    });
    expect(small.status).toBe(201);
    expect(await readIdempotencyRows(client.userId)).toHaveLength(1);

    const bigKey = generateIdempotencyKey();
    const big = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key: bigKey,
      body: { label: 'big', pad: 17000 },
    });
    expect(big.status).toBe(500);
    expect(big.body.error.code).toBe('INTERNAL_ERROR');
    expect(await readIdempotencyRows(client.userId)).toHaveLength(1);
    expect(await countUserTags(client.userId)).toBe(1);
  });

  it('rejects non-integer JSON numbers with 422 VALIDATION_FAILED before work', async () => {
    const client = await signupClient();
    const key = generateIdempotencyKey();
    const response = await idempotentRequest(client, 'POST', '/api/v1/fixture/create', {
      key,
      body: { label: 'amount', amount: 10.5 },
    });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(response.body.error.fields[0].code).toBe('INVALID_NUMBER');
    expect(controller.calls).toBe(0);
    expect(await readIdempotencyRows(client.userId)).toHaveLength(0);
  });

  it('ignores Idempotency-Key on endpoints that are not starred', async () => {
    const key = generateIdempotencyKey();
    const response = await request(server)
      .get('/api/v1/meta/legal')
      .set('Idempotency-Key', key);
    expect(response.status).toBe(200);
    expect(response.headers['idempotency-replayed']).toBeUndefined();
    const total = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM idempotency_keys',
      );
      return result.rows[0]?.count ?? 0;
    });
    expect(total).toBe(0);
  });
});
