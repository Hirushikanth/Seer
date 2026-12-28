import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { mapDatabaseError } from '../../src/common/errors/index.js';
import { installPlatformKernel } from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import {
  IDEMPOTENCY_SCOPES,
  computeRequestHash,
  type IdempotencyRequestContext,
} from '../../src/idempotency/index.js';
import { CategoriesModule } from '../../src/ledger/categories/categories.module.js';
import { CategoriesService } from '../../src/ledger/categories/categories.service.js';
import { TagsModule } from '../../src/ledger/tags/tags.module.js';
import { createIntegrationPools, uniqueSuffix, withOwnerClient } from './helpers.js';
import { integrationApiConfig, prepareDatabaseEnv } from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  insertCategoryFixture,
  insertTagFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerTestUser,
} from './ledger-helpers.js';

const OPEN_DATE = '2024-01-15';

interface CategoryBody {
  id: string;
  name: string;
  kind: 'INCOME' | 'EXPENSE';
  parentId: string | null;
  archivedAt: string | null;
  systemKey: string | null;
  builtIn: boolean;
}

interface TagBody {
  id: string;
  name: string;
  archivedAt: string | null;
  used: boolean;
}

interface AuditRow {
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: string;
  request_id: string | null;
  metadata: Record<string, unknown>;
}

interface CategoryRow {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
  archived_at: Date | null;
  system_key: string | null;
}

interface TagRow {
  id: string;
  name: string;
  archived_at: Date | null;
}

async function categoryRow(userId: string, id: string): Promise<CategoryRow | null> {
  return withOwnerClient(async (client) => {
    const result = await client.query<CategoryRow>(
      `SELECT id::text AS id, name, kind, parent_id::text AS parent_id, archived_at, system_key
         FROM categories WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    return result.rows[0] ?? null;
  });
}

async function tagRow(userId: string, id: string): Promise<TagRow | null> {
  return withOwnerClient(async (client) => {
    const result = await client.query<TagRow>(
      `SELECT id::text AS id, name, archived_at FROM tags WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    return result.rows[0] ?? null;
  });
}

async function getAudits(
  userId: string,
  actionPrefix: string,
): Promise<AuditRow[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<AuditRow>(
      `SELECT action, target_type, target_id::text AS target_id, outcome,
              request_id::text AS request_id, metadata
         FROM audit_events
        WHERE actor_id = $1 AND action LIKE $2 || '%'
        ORDER BY id`,
      [userId, actionPrefix],
    );
    return result.rows;
  });
}

async function auditCount(userId: string, action: string): Promise<number> {
  const rows = await getAudits(userId, action);
  return rows.filter((row) => row.action === action).length;
}

async function postExpenseWithCategory(
  pools: DatabasePools,
  userId: string,
  account: { id: string; ledgerAccountId: string; currency: string },
  categoryId: string,
  amount: string,
): Promise<string> {
  return pools.withUserTx(userId, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ledger_accounts (user_id, kind, currency, category_id)
       VALUES ($1, 'CATEGORY', $2, $3)
       ON CONFLICT (user_id, category_id, currency) WHERE category_id IS NOT NULL
       DO NOTHING
       RETURNING id::text AS id`,
      [userId, account.currency, categoryId],
    );
    let categoryLedgerId = inserted.rows[0]?.id;
    if (categoryLedgerId === undefined) {
      const existing = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ledger_accounts
          WHERE user_id = $1 AND category_id = $2 AND currency = $3`,
        [userId, categoryId, account.currency],
      );
      categoryLedgerId = existing.rows[0]?.id;
    }
    if (categoryLedgerId === undefined) throw new Error('category ledger missing');
    const tx = await client.query<{ id: string }>(
      `INSERT INTO transactions (user_id, type, effective_date)
       VALUES ($1, 'EXPENSE', $2::date) RETURNING id::text AS id`,
      [userId, OPEN_DATE],
    );
    const txId = tx.rows[0]?.id;
    if (txId === undefined) throw new Error('fixture transaction insert failed');
    await client.query(
      `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
       VALUES ($1, $2, $3, $4::numeric, $5), ($1, $2, $6, $7::numeric, $5)`,
      [userId, txId, account.ledgerAccountId, `-${amount}`, account.currency, categoryLedgerId, amount],
    );
    await client.query(
      `UPDATE transactions SET status = 'POSTED' WHERE user_id = $1 AND id = $2`,
      [userId, txId],
    );
    return txId;
  });
}

async function attachTagToDraftTransaction(
  pools: DatabasePools,
  userId: string,
  tagId: string,
): Promise<string> {
  return pools.withUserTx(userId, async (client) => {
    const tx = await client.query<{ id: string }>(
      `INSERT INTO transactions (user_id, type, effective_date)
       VALUES ($1, 'EXPENSE', $2::date) RETURNING id::text AS id`,
      [userId, OPEN_DATE],
    );
    const txId = tx.rows[0]?.id;
    if (txId === undefined) throw new Error('fixture transaction insert failed');
    await client.query(
      `INSERT INTO transaction_tags (user_id, transaction_id, tag_id) VALUES ($1, $2, $3)`,
      [userId, txId, tagId],
    );
    return txId;
  });
}

async function createCategory(
  user: LedgerTestUser,
  body: Record<string, unknown>,
): Promise<CategoryBody> {
  const response = await idempotentRequest(user.client, 'POST', '/api/v1/categories', { body });
  expect(response.status).toBe(201);
  return response.body as CategoryBody;
}

async function createTag(
  user: LedgerTestUser,
  name: string,
): Promise<TagBody> {
  const response = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
    body: { name },
  });
  expect(response.status).toBe(201);
  return response.body as TagBody;
}

describe('categories and tags endpoints (PostgreSQL 16, booted Nest app)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;

  beforeAll(async () => {
    prepareDatabaseEnv();
    config = integrationApiConfig();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, CategoriesModule, TagsModule],
    })
      .overrideProvider(AppConfig)
      .useValue({ get: () => config })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    installPlatformKernel(app, { appOrigin: config.appOrigin });
    await app.init();
    server = app.getHttpServer() as Server;
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function signup(): Promise<LedgerTestUser> {
    return signupLedgerUser({ server, config });
  }

  describe('categories', () => {
    it('lists the 15 built-ins with kind and archive filters and validates the query', async () => {
      const user = await signup();
      const list = await user.client.get('/api/v1/categories');
      expect(list.status).toBe(200);
      const items = (list.body as { items: CategoryBody[] }).items;
      expect(items).toHaveLength(15);
      expect(items.every((item) => item.builtIn && item.systemKey !== null)).toBe(true);
      expect(items.every((item) => item.parentId === null && item.archivedAt === null)).toBe(true);
      expect(items.map((item) => item.systemKey).sort()).toEqual(
        [
          'expense_bank_charges',
          'expense_education',
          'expense_entertainment',
          'expense_food',
          'expense_health',
          'expense_housing',
          'expense_other',
          'expense_personal_care',
          'expense_shopping',
          'expense_transport',
          'expense_utilities',
          'income_business',
          'income_interest',
          'income_other',
          'income_salary',
        ].sort(),
      );

      const income = await user.client.get('/api/v1/categories?kind=INCOME');
      expect((income.body as { items: CategoryBody[] }).items).toHaveLength(4);
      expect(
        (income.body as { items: CategoryBody[] }).items.every((item) => item.kind === 'INCOME'),
      ).toBe(true);
      const expense = await user.client.get('/api/v1/categories?kind=EXPENSE');
      expect((expense.body as { items: CategoryBody[] }).items).toHaveLength(11);
      const withArchived = await user.client.get('/api/v1/categories?includeArchived=true');
      expect((withArchived.body as { items: CategoryBody[] }).items).toHaveLength(15);

      const badKind = await user.client.get('/api/v1/categories?kind=TRANSFER');
      expect(badKind.status).toBe(422);
      const badArchived = await user.client.get('/api/v1/categories?includeArchived=yes');
      expect(badArchived.status).toBe(422);
      const unknownQuery = await user.client.get('/api/v1/categories?unknown=1');
      expect(unknownQuery.status).toBe(422);
      const noAuth = await user.client.get('/api/v1/categories', { omitAuth: true });
      expect(noAuth.status).toBe(401);
    });

    it('refuses rename, kind/parent change, archive, unarchive and delete on built-ins', async () => {
      const user = await signup();
      const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');

      const rename = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${food.id}`,
        { body: { name: 'Renamed' } },
      );
      expect(rename.status).toBe(409);
      expect(rename.body.error.code).toBe('BUILT_IN_CATEGORY');

      const reparent = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${food.id}`,
        { body: { parentId: randomUUID() } },
      );
      expect(reparent.status).toBe(409);
      expect(reparent.body.error.code).toBe('BUILT_IN_CATEGORY');

      const kindChange = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${food.id}`,
        { body: { kind: 'INCOME' } },
      );
      expect(kindChange.status).toBe(409);
      expect(kindChange.body.error.code).toBe('BUILT_IN_CATEGORY');

      const archive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${food.id}/archive`,
      );
      expect(archive.status).toBe(409);
      expect(archive.body.error.code).toBe('BUILT_IN_CATEGORY');

      const unarchive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${food.id}/unarchive`,
      );
      expect(unarchive.status).toBe(409);
      expect(unarchive.body.error.code).toBe('BUILT_IN_CATEGORY');

      const remove = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${food.id}`,
      );
      expect(remove.status).toBe(409);
      expect(remove.body.error.code).toBe('BUILT_IN_CATEGORY');

      const row = await categoryRow(user.userId, food.id);
      expect(row).toMatchObject({
        name: 'Food',
        kind: 'EXPENSE',
        parent_id: null,
        archived_at: null,
        system_key: 'expense_food',
      });
      const audits = await getAudits(user.userId, 'ledger.category.');
      expect(audits).toHaveLength(0);
    });

    it('creates custom categories and subcategories enforcing kind, parent and unique name rules', async () => {
      const user = await signup();
      const other = await signup();

      const create = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'Groceries', kind: 'EXPENSE' },
      });
      expect(create.status).toBe(201);
      const requestId = create.headers['x-request-id'];
      const root = create.body as CategoryBody;
      expect(root).toMatchObject({
        name: 'Groceries',
        kind: 'EXPENSE',
        parentId: null,
        archivedAt: null,
        systemKey: null,
        builtIn: false,
      });
      const row = await categoryRow(user.userId, root.id);
      expect(row).toMatchObject({ name: 'Groceries', kind: 'EXPENSE', system_key: null });
      const audits = await getAudits(user.userId, 'ledger.category.create');
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: 'ledger.category.create',
        target_type: 'category',
        target_id: root.id,
        outcome: 'SUCCESS',
        request_id: requestId,
      });

      const childRes = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'Fruit', kind: 'EXPENSE', parentId: root.id },
      });
      expect(childRes.status).toBe(201);
      const child = childRes.body as CategoryBody;
      expect(child.parentId).toBe(root.id);

      const dupChild = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'Fruit', kind: 'EXPENSE', parentId: root.id },
      });
      expect(dupChild.status).toBe(409);
      expect(dupChild.body.error.code).toBe('NAME_TAKEN');

      const dupRoot = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'Groceries', kind: 'EXPENSE' },
      });
      expect(dupRoot.status).toBe(409);
      expect(dupRoot.body.error.code).toBe('NAME_TAKEN');

      // Same name under a different kind or parent is allowed.
      const sameNameIncome = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'Groceries', kind: 'INCOME' },
      });
      expect(sameNameIncome.status).toBe(201);
      const otherParent = await createCategory(user, { name: 'Household', kind: 'EXPENSE' });
      const sameNameOtherParent = await idempotentRequest(
        user.client,
        'POST',
        '/api/v1/categories',
        { body: { name: 'Fruit', kind: 'EXPENSE', parentId: otherParent.id } },
      );
      expect(sameNameOtherParent.status).toBe(201);

      const wrongKindParent = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'SalarySub', kind: 'INCOME', parentId: root.id },
      });
      expect(wrongKindParent.status).toBe(422);
      expect(wrongKindParent.body.error.code).toBe('CATEGORY_KIND_MISMATCH');

      // Another user referencing this parent gets 404 through RLS isolation.
      const otherForeign = await idempotentRequest(other.client, 'POST', '/api/v1/categories', {
        body: { name: 'Stolen', kind: 'EXPENSE', parentId: root.id },
      });
      expect(otherForeign.status).toBe(404);
      expect(otherForeign.body.error.code).toBe('NOT_FOUND');

      const missingParent = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        body: { name: 'Orphan', kind: 'EXPENSE', parentId: randomUUID() },
      });
      expect(missingParent.status).toBe(404);

      const invalidBodies: unknown[] = [
        { name: 'Bad', kind: 'EXPENSE', parentId: 'not-a-uuid' },
        { name: 'Bad', kind: 'EXPENSE', systemKey: 'expense_bad' },
        { name: 'Bad', kind: 'EXPENSE', builtIn: true },
        { name: '', kind: 'EXPENSE' },
        { name: 'Bad', kind: 'TRANSFER' },
        { kind: 'EXPENSE' },
        { name: 'Bad' },
        { name: 'Bad', kind: 'EXPENSE', extra: 1 },
      ];
      for (const body of invalidBodies) {
        const response = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
          body,
        });
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
      }

      const expenseList = await user.client.get('/api/v1/categories?kind=EXPENSE');
      const names = (expenseList.body as { items: CategoryBody[] }).items.map((item) => item.name);
      expect(names).toContain('Groceries');
      expect(names).toContain('Fruit');
    });

    it('updates custom categories, prevents cycles and enforces parent state and kind-in-use', async () => {
      const user = await signup();
      const other = await signup();
      const rootA = await createCategory(user, { name: 'A', kind: 'EXPENSE' });
      const rootB = await createCategory(user, { name: 'B', kind: 'EXPENSE' });
      const childA1 = await createCategory(user, {
        name: 'A1',
        kind: 'EXPENSE',
        parentId: rootA.id,
      });
      const grandchild = await createCategory(user, {
        name: 'A1a',
        kind: 'EXPENSE',
        parentId: childA1.id,
      });
      const incomeRoot = await createCategory(user, { name: 'Inc', kind: 'INCOME' });

      const rename = await idempotentRequest(user.client, 'PATCH', `/api/v1/categories/${rootA.id}`, {
        body: { name: 'Alpha' },
      });
      expect(rename.status).toBe(200);
      expect((rename.body as CategoryBody).name).toBe('Alpha');
      expect((await categoryRow(user.userId, rootA.id))?.name).toBe('Alpha');
      expect(await auditCount(user.userId, 'ledger.category.update')).toBe(1);

      const selfParent = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${rootA.id}`,
        { body: { parentId: rootA.id } },
      );
      expect(selfParent.status).toBe(422);
      expect(selfParent.body.error.code).toBe('CATEGORY_CYCLE');

      for (const descendant of [childA1, grandchild]) {
        const cycle = await idempotentRequest(
          user.client,
          'PATCH',
          `/api/v1/categories/${rootA.id}`,
          { body: { parentId: descendant.id } },
        );
        expect(cycle.status).toBe(422);
        expect(cycle.body.error.code).toBe('CATEGORY_CYCLE');
      }
      expect((await categoryRow(user.userId, rootA.id))?.parent_id).toBeNull();

      // Archived parent blocks moving an active child under it.
      const archiveB = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${rootB.id}/archive`,
      );
      expect(archiveB.status).toBe(200);
      const underArchived = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${childA1.id}`,
        { body: { parentId: rootB.id } },
      );
      expect(underArchived.status).toBe(409);
      expect(underArchived.body.error.code).toBe('CATEGORY_PARENT_ARCHIVED');

      // Kind change blocked when children exist.
      const kindWithChildren = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${rootA.id}`,
        { body: { kind: 'INCOME' } },
      );
      expect(kindWithChildren.status).toBe(409);
      expect(kindWithChildren.body.error.code).toBe('CATEGORY_IN_USE');
      expect((await categoryRow(user.userId, rootA.id))?.kind).toBe('EXPENSE');

      // Kind change allowed on an unused leaf, then reparented under a matching-kind parent.
      const solo = await createCategory(user, { name: 'Solo', kind: 'EXPENSE' });
      const changeKind = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${solo.id}`,
        { body: { kind: 'INCOME' } },
      );
      expect(changeKind.status).toBe(200);
      expect((changeKind.body as CategoryBody).kind).toBe('INCOME');
      const reparent = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${solo.id}`,
        { body: { parentId: incomeRoot.id } },
      );
      expect(reparent.status).toBe(200);
      expect((reparent.body as CategoryBody).parentId).toBe(incomeRoot.id);

      // Wrong-kind parent after a kind change.
      const wrongKind = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${childA1.id}`,
        { body: { kind: 'INCOME' } },
      );
      expect(wrongKind.status).toBe(409);
      expect(wrongKind.body.error.code).toBe('CATEGORY_IN_USE');
      const soloBack = await createCategory(user, { name: 'Solo2', kind: 'EXPENSE' });
      const mismatch = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${soloBack.id}`,
        { body: { parentId: incomeRoot.id } },
      );
      expect(mismatch.status).toBe(422);
      expect(mismatch.body.error.code).toBe('CATEGORY_KIND_MISMATCH');

      // Duplicate name after rename.
      const dup1 = await createCategory(user, { name: 'Dup1', kind: 'EXPENSE' });
      await createCategory(user, { name: 'Dup2', kind: 'EXPENSE' });
      const dupRename = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${dup1.id}`,
        { body: { name: 'Dup2' } },
      );
      expect(dupRename.status).toBe(409);
      expect(dupRename.body.error.code).toBe('NAME_TAKEN');

      // Foreign and missing parents are 404.
      const otherRoot = await createCategory(other, { name: 'OtherRoot', kind: 'EXPENSE' });
      for (const parentId of [otherRoot.id, randomUUID()]) {
        const response = await idempotentRequest(
          user.client,
          'PATCH',
          `/api/v1/categories/${soloBack.id}`,
          { body: { parentId } },
        );
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }

      // systemKey/builtIn/empty updates fail validation.
      for (const body of [{}, { systemKey: 'expense_x' }, { builtIn: false }, { name: '' }]) {
        const response = await idempotentRequest(
          user.client,
          'PATCH',
          `/api/v1/categories/${soloBack.id}`,
          { body },
        );
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
      }

      // Posting to a category fixes its kind and blocks deletion.
      const catLedger = await createCategory(user, { name: 'UsedLedger', kind: 'EXPENSE' });
      const account = await insertAccountFixture(pools, user.userId);
      await postExpenseWithCategory(pools, user.userId, account, catLedger.id, '20.00');
      const kindAfterPosting = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${catLedger.id}`,
        { body: { kind: 'INCOME' } },
      );
      expect(kindAfterPosting.status).toBe(409);
      expect(kindAfterPosting.body.error.code).toBe('CATEGORY_IN_USE');
      const renameAfterPosting = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${catLedger.id}`,
        { body: { name: 'UsedLedgerRenamed' } },
      );
      expect(renameAfterPosting.status).toBe(200);
      const deleteUsed = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${catLedger.id}`,
      );
      expect(deleteUsed.status).toBe(409);
      expect(deleteUsed.body.error.code).toBe('RESOURCE_IN_USE');

      // A budget also fixes kind and blocks deletion.
      const catBudget = await createCategory(user, { name: 'UsedBudget', kind: 'EXPENSE' });
      await withOwnerClient(async (client) => {
        await client.query(
          `INSERT INTO budgets (user_id, category_id, month, limit_amount, currency)
           VALUES ($1, $2, '2024-01-01', 100.00, 'LKR')`,
          [user.userId, catBudget.id],
        );
      });
      const kindWithBudget = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/categories/${catBudget.id}`,
        { body: { kind: 'INCOME' } },
      );
      expect(kindWithBudget.status).toBe(409);
      expect(kindWithBudget.body.error.code).toBe('CATEGORY_IN_USE');
      const deleteBudget = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${catBudget.id}`,
      );
      expect(deleteBudget.status).toBe(409);
      expect(deleteBudget.body.error.code).toBe('RESOURCE_IN_USE');
    });

    it('archives children first, lists archived on request and unarchives only under an active parent', async () => {
      const user = await signup();
      const other = await signup();
      const parent = await createCategory(user, { name: 'Parent', kind: 'EXPENSE' });
      const child1 = await createCategory(user, {
        name: 'Child1',
        kind: 'EXPENSE',
        parentId: parent.id,
      });
      const child2 = await createCategory(user, {
        name: 'Child2',
        kind: 'EXPENSE',
        parentId: parent.id,
      });

      const parentFirst = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${parent.id}/archive`,
      );
      expect(parentFirst.status).toBe(409);
      expect(parentFirst.body.error.code).toBe('CATEGORY_HAS_ACTIVE_CHILDREN');

      const archiveChild1 = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${child1.id}/archive`,
      );
      expect(archiveChild1.status).toBe(200);
      const archivedChild1 = archiveChild1.body as CategoryBody;
      expect(archivedChild1.archivedAt).toEqual(expect.any(String));
      expect((await categoryRow(user.userId, child1.id))?.archived_at).toBeInstanceOf(Date);
      expect(await auditCount(user.userId, 'ledger.category.archive')).toBe(1);

      const repeatArchive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${child1.id}/archive`,
      );
      expect(repeatArchive.status).toBe(200);
      expect(repeatArchive.text).toBe(archiveChild1.text);
      expect(await auditCount(user.userId, 'ledger.category.archive')).toBe(1);

      const stillBlocked = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${parent.id}/archive`,
      );
      expect(stillBlocked.status).toBe(409);
      expect(stillBlocked.body.error.code).toBe('CATEGORY_HAS_ACTIVE_CHILDREN');

      await idempotentRequest(user.client, 'POST', `/api/v1/categories/${child2.id}/archive`);
      const archiveParent = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${parent.id}/archive`,
      );
      expect(archiveParent.status).toBe(200);
      expect((archiveParent.body as CategoryBody).archivedAt).toEqual(expect.any(String));

      const defaultList = await user.client.get('/api/v1/categories');
      const defaultIds = (defaultList.body as { items: CategoryBody[] }).items.map((item) => item.id);
      expect(defaultIds).not.toContain(parent.id);
      expect(defaultIds).not.toContain(child1.id);
      const withArchived = await user.client.get('/api/v1/categories?includeArchived=true');
      const allIds = (withArchived.body as { items: CategoryBody[] }).items.map((item) => item.id);
      expect(allIds).toContain(parent.id);
      expect(allIds).toContain(child1.id);
      expect(allIds).toContain(child2.id);

      const unarchiveUnderArchived = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${child1.id}/unarchive`,
      );
      expect(unarchiveUnderArchived.status).toBe(409);
      expect(unarchiveUnderArchived.body.error.code).toBe('CATEGORY_PARENT_ARCHIVED');

      const unarchiveParent = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${parent.id}/unarchive`,
      );
      expect(unarchiveParent.status).toBe(200);
      expect((unarchiveParent.body as CategoryBody).archivedAt).toBeNull();
      const unarchiveAudits = (await getAudits(user.userId, 'ledger.category.update')).filter(
        (row) => row.metadata['result_code'] === 'UNARCHIVED',
      );
      expect(unarchiveAudits).toHaveLength(1);
      expect(unarchiveAudits[0]).toMatchObject({
        target_id: parent.id,
        metadata: { result_code: 'UNARCHIVED' },
      });
      const repeatUnarchive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${parent.id}/unarchive`,
      );
      expect(repeatUnarchive.status).toBe(200);
      expect(repeatUnarchive.text).toBe(unarchiveParent.text);
      const unarchiveAuditsAfter = (await getAudits(user.userId, 'ledger.category.update')).filter(
        (row) => row.metadata['result_code'] === 'UNARCHIVED',
      );
      expect(unarchiveAuditsAfter).toHaveLength(1);

      const unarchiveChild1 = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${child1.id}/unarchive`,
      );
      expect(unarchiveChild1.status).toBe(200);
      expect((unarchiveChild1.body as CategoryBody).archivedAt).toBeNull();
      const unarchiveChild2 = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/categories/${child2.id}/unarchive`,
      );
      expect(unarchiveChild2.status).toBe(200);

      // Cross-user isolation on the lifecycle routes and list.
      const otherList = await other.client.get('/api/v1/categories?includeArchived=true');
      expect((otherList.body as { items: CategoryBody[] }).items).toHaveLength(15);
      for (const [method, path] of [
        ['POST', `/api/v1/categories/${parent.id}/archive`],
        ['POST', `/api/v1/categories/${parent.id}/unarchive`],
      ] as const) {
        const response = await idempotentRequest(other.client, method, path);
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }
    });

    it('deletes only unused custom categories and replays idempotently', async () => {
      const user = await signup();
      const other = await signup();
      const key = generateIdempotencyKey();
      const createBody = { name: 'Disposable', kind: 'EXPENSE' };
      const created = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        key,
        body: createBody,
      });
      expect(created.status).toBe(201);
      const replay = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        key,
        body: createBody,
      });
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.text).toBe(created.text);
      const reused = await idempotentRequest(user.client, 'POST', '/api/v1/categories', {
        key,
        body: { name: 'Different', kind: 'EXPENSE' },
      });
      expect(reused.status).toBe(409);
      expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      await withOwnerClient(async (client) => {
        const count = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM categories
            WHERE user_id = $1 AND name = 'Disposable'`,
          [user.userId],
        );
        expect(count.rows[0]?.count).toBe(1);
      });
      const disposableId = (created.body as CategoryBody).id;

      const deleteKey = generateIdempotencyKey();
      const remove = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${disposableId}`,
        { key: deleteKey },
      );
      expect(remove.status).toBe(204);
      expect(remove.text).toBe('');
      const removeReplay = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${disposableId}`,
        { key: deleteKey },
      );
      expect(removeReplay.status).toBe(204);
      expect(removeReplay.text).toBe('');
      expect(removeReplay.headers['idempotency-replayed']).toBe('true');
      expect(await categoryRow(user.userId, disposableId)).toBeNull();
      expect(await auditCount(user.userId, 'ledger.category.delete')).toBe(1);
      const idemRow = await withOwnerClient(async (client) => {
        const result = await client.query<{ response_status: number; response_body: unknown }>(
          `SELECT response_status, response_body FROM idempotency_keys
            WHERE user_id = $1 AND key = $2`,
          [user.userId, deleteKey],
        );
        return result.rows[0];
      });
      expect(idemRow).toEqual({ response_status: 204, response_body: null });

      const parent = await createCategory(user, { name: 'WithChild', kind: 'EXPENSE' });
      await createCategory(user, { name: 'TheChild', kind: 'EXPENSE', parentId: parent.id });
      const deleteWithChild = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${parent.id}`,
      );
      expect(deleteWithChild.status).toBe(409);
      expect(deleteWithChild.body.error.code).toBe('RESOURCE_IN_USE');

      const used = await createCategory(user, { name: 'Posted', kind: 'EXPENSE' });
      const account = await insertAccountFixture(pools, user.userId);
      await postExpenseWithCategory(pools, user.userId, account, used.id, '5.00');
      const deletePosted = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/categories/${used.id}`,
      );
      expect(deletePosted.status).toBe(409);
      expect(deletePosted.body.error.code).toBe('RESOURCE_IN_USE');

      const foreign = await insertCategoryFixture(pools, other.userId);
      for (const [method, path] of [
        ['DELETE', `/api/v1/categories/${foreign.id}`],
        ['PATCH', `/api/v1/categories/${foreign.id}`],
        ['POST', `/api/v1/categories/${foreign.id}/archive`],
        ['POST', `/api/v1/categories/${foreign.id}/unarchive`],
      ] as const) {
        const response = await idempotentRequest(
          user.client,
          method,
          path,
          method === 'PATCH' ? { body: { name: 'Hijack' } } : {},
        );
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }
      const malformed = await idempotentRequest(user.client, 'DELETE', '/api/v1/categories/nope');
      expect(malformed.status).toBe(404);
      expect((await categoryRow(other.userId, foreign.id))?.name).toBe(foreign.name);
    });

    it('rolls back the category change when the audit insert fails', async () => {
      const user = await signup();
      const created = await createCategory(user, { name: 'Before', kind: 'EXPENSE' });
      const service = app.get(CategoriesService);
      const key = generateIdempotencyKey();
      const context: IdempotencyRequestContext = {
        userId: user.userId,
        scope: IDEMPOTENCY_SCOPES.CATEGORIES_UPDATE,
        key,
        requestHash: computeRequestHash({
          method: 'PATCH',
          path: `/api/v1/categories/${created.id}`,
          body: { name: 'After' },
        }),
      };
      await expect(
        service.update(
          context,
          { userId: user.userId, requestId: 'not-a-uuid' },
          created.id,
          { name: 'After' },
        ),
      ).rejects.toThrow();
      expect((await categoryRow(user.userId, created.id))?.name).toBe('Before');
      expect(await auditCount(user.userId, 'ledger.category.update')).toBe(0);
    });
  });

  describe('tags', () => {
    it('creates tags with trimmed NFC names, rejects invalid names and duplicates', async () => {
      const user = await signup();
      const other = await signup();
      const empty = await user.client.get('/api/v1/tags');
      expect(empty.status).toBe(200);
      expect(empty.body).toEqual({ items: [] });

      const create = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
        body: { name: '  Cafe\u0301  ' },
      });
      expect(create.status).toBe(201);
      expect(create.body).toEqual({
        id: expect.any(String),
        name: 'Caf\u00e9',
        archivedAt: null,
        used: false,
      });
      const created = create.body as TagBody;
      expect((await tagRow(user.userId, created.id))?.name).toBe('Caf\u00e9');
      const audits = await getAudits(user.userId, 'ledger.tag.create');
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: 'ledger.tag.create',
        target_type: 'tag',
        target_id: created.id,
        outcome: 'SUCCESS',
        request_id: create.headers['x-request-id'],
      });

      for (const name of ['Caf\u00e9', '  Cafe\u0301 ']) {
        const duplicate = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
          body: { name },
        });
        expect(duplicate.status).toBe(409);
        expect(duplicate.body.error.code).toBe('NAME_TAKEN');
      }
      // Names are unique per user, not globally.
      const otherTag = await idempotentRequest(other.client, 'POST', '/api/v1/tags', {
        body: { name: 'Caf\u00e9' },
      });
      expect(otherTag.status).toBe(201);

      for (const body of [
        { name: '   ' },
        { name: '' },
        { name: 'x'.repeat(51) },
        { name: 7 },
        {},
        { name: 'Valid', archivedAt: null },
        { name: 'Valid', used: true },
      ]) {
        const response = await idempotentRequest(user.client, 'POST', '/api/v1/tags', { body });
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
      }
      const listed = await user.client.get('/api/v1/tags');
      expect((listed.body as { items: TagBody[] }).items).toHaveLength(1);
      const badQuery = await user.client.get('/api/v1/tags?includeArchived=maybe');
      expect(badQuery.status).toBe(422);
      const unknownQuery = await user.client.get('/api/v1/tags?unknown=1');
      expect(unknownQuery.status).toBe(422);
    });

    it('renames and deletes only unused tags and refuses rename/delete after use', async () => {
      const user = await signup();
      const other = await signup();
      const unused = await createTag(user, 'Unused');
      const rename = await idempotentRequest(user.client, 'PATCH', `/api/v1/tags/${unused.id}`, {
        body: { name: '  Renamed  ' },
      });
      expect(rename.status).toBe(200);
      expect((rename.body as TagBody).name).toBe('Renamed');
      expect((await tagRow(user.userId, unused.id))?.name).toBe('Renamed');
      expect(await auditCount(user.userId, 'ledger.tag.update')).toBe(1);

      await createTag(user, 'Other');
      const duplicateRename = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/tags/${unused.id}`,
        { body: { name: 'Other' } },
      );
      expect(duplicateRename.status).toBe(409);
      expect(duplicateRename.body.error.code).toBe('NAME_TAKEN');

      const remove = await idempotentRequest(user.client, 'DELETE', `/api/v1/tags/${unused.id}`);
      expect(remove.status).toBe(204);
      expect(remove.text).toBe('');
      expect(await tagRow(user.userId, unused.id)).toBeNull();
      expect(await auditCount(user.userId, 'ledger.tag.delete')).toBe(1);

      const usedTagRes = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
        body: { name: 'Used' },
      });
      const usedTag = usedTagRes.body as TagBody;
      await attachTagToDraftTransaction(pools, user.userId, usedTag.id);
      const list = await user.client.get('/api/v1/tags');
      const listed = (list.body as { items: TagBody[] }).items.find(
        (item) => item.id === usedTag.id,
      );
      expect(listed?.used).toBe(true);

      const usedRename = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/tags/${usedTag.id}`,
        { body: { name: 'UsedRenamed' } },
      );
      expect(usedRename.status).toBe(409);
      expect(usedRename.body.error.code).toBe('RESOURCE_IN_USE');
      expect((await tagRow(user.userId, usedTag.id))?.name).toBe('Used');

      // Sending the same name is not a rename and succeeds.
      const sameName = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/tags/${usedTag.id}`,
        { body: { name: 'Used' } },
      );
      expect(sameName.status).toBe(200);
      expect((sameName.body as TagBody).name).toBe('Used');

      const usedDelete = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/tags/${usedTag.id}`,
      );
      expect(usedDelete.status).toBe(409);
      expect(usedDelete.body.error.code).toBe('RESOURCE_IN_USE');
      expect(await tagRow(user.userId, usedTag.id)).not.toBeNull();

      // A used tag can still be archived.
      const archiveUsed = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/tags/${usedTag.id}/archive`,
      );
      expect(archiveUsed.status).toBe(200);
      expect((archiveUsed.body as TagBody).archivedAt).toEqual(expect.any(String));
      expect((archiveUsed.body as TagBody).used).toBe(true);

      const foreignTag = await insertTagFixture(pools, other.userId);
      for (const [method, path] of [
        ['PATCH', `/api/v1/tags/${foreignTag.id}`],
        ['DELETE', `/api/v1/tags/${foreignTag.id}`],
        ['POST', `/api/v1/tags/${foreignTag.id}/archive`],
        ['POST', `/api/v1/tags/${foreignTag.id}/unarchive`],
      ] as const) {
        const response = await idempotentRequest(
          user.client,
          method,
          path,
          method === 'PATCH' ? { body: { name: 'Hijack' } } : {},
        );
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }
      const otherList = await other.client.get('/api/v1/tags?includeArchived=true');
      expect(
        (otherList.body as { items: TagBody[] }).items.map((item) => item.id),
      ).toEqual([foreignTag.id]);
      expect((await tagRow(other.userId, foreignTag.id))?.name).toBe(foreignTag.name);
    });

    it('archives and unarchives tags, blocks attaching archived tags, and repeats unchanged', async () => {
      const user = await signup();
      const created = await createTag(user, 'Travel');
      const archive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/tags/${created.id}/archive`,
      );
      expect(archive.status).toBe(200);
      const archived = archive.body as TagBody;
      expect(archived.archivedAt).toEqual(expect.any(String));
      expect((await tagRow(user.userId, created.id))?.archived_at).toBeInstanceOf(Date);
      expect(await auditCount(user.userId, 'ledger.tag.archive')).toBe(1);

      const repeatArchive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/tags/${created.id}/archive`,
      );
      expect(repeatArchive.status).toBe(200);
      expect(repeatArchive.text).toBe(archive.text);
      expect(await auditCount(user.userId, 'ledger.tag.archive')).toBe(1);

      const defaultList = await user.client.get('/api/v1/tags');
      expect((defaultList.body as { items: TagBody[] }).items).toEqual([]);
      const all = await user.client.get('/api/v1/tags?includeArchived=true');
      expect((all.body as { items: TagBody[] }).items).toHaveLength(1);

      let caught: unknown;
      try {
        await attachTagToDraftTransaction(pools, user.userId, created.id);
      } catch (error) {
        caught = error;
      }
      expect((caught as { code?: string }).code).toBe('SE097');
      expect(mapDatabaseError(caught)).toMatchObject({ status: 409, code: 'TAG_ARCHIVED' });

      const unarchive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/tags/${created.id}/unarchive`,
      );
      expect(unarchive.status).toBe(200);
      expect((unarchive.body as TagBody).archivedAt).toBeNull();
      const resultAudits = (await getAudits(user.userId, 'ledger.tag.update')).filter(
        (row) => row.metadata['result_code'] === 'UNARCHIVED',
      );
      expect(resultAudits).toHaveLength(1);
      expect(resultAudits[0]).toMatchObject({
        target_id: created.id,
        metadata: { result_code: 'UNARCHIVED' },
      });

      const repeatUnarchive = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/tags/${created.id}/unarchive`,
      );
      expect(repeatUnarchive.status).toBe(200);
      expect(repeatUnarchive.text).toBe(unarchive.text);
      const resultAuditsAfter = (await getAudits(user.userId, 'ledger.tag.update')).filter(
        (row) => row.metadata['result_code'] === 'UNARCHIVED',
      );
      expect(resultAuditsAfter).toHaveLength(1);

      // Once unarchived the tag can be attached again.
      await attachTagToDraftTransaction(pools, user.userId, created.id);
      const listed = await user.client.get('/api/v1/tags');
      expect((listed.body as { items: TagBody[] }).items[0]?.used).toBe(true);
    });

    it('replays tag create and delete idempotently with a 204 null body', async () => {
      const user = await signup();
      const key = generateIdempotencyKey();
      const create = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
        key,
        body: { name: `Idem_${uniqueSuffix()}` },
      });
      expect(create.status).toBe(201);
      const tagId = (create.body as TagBody).id;
      const replay = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
        key,
        body: { name: (create.body as TagBody).name },
      });
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.text).toBe(create.text);
      const reused = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
        key,
        body: { name: 'SomethingElse' },
      });
      expect(reused.status).toBe(409);
      expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

      const deleteKey = generateIdempotencyKey();
      const remove = await idempotentRequest(user.client, 'DELETE', `/api/v1/tags/${tagId}`, {
        key: deleteKey,
      });
      expect(remove.status).toBe(204);
      expect(remove.text).toBe('');
      const removeReplay = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/tags/${tagId}`,
        { key: deleteKey },
      );
      expect(removeReplay.status).toBe(204);
      expect(removeReplay.text).toBe('');
      expect(removeReplay.headers['idempotency-replayed']).toBe('true');
      const row = await withOwnerClient(async (client) => {
        const result = await client.query<{ response_status: number; response_body: unknown }>(
          `SELECT response_status, response_body FROM idempotency_keys
            WHERE user_id = $1 AND key = $2`,
          [user.userId, deleteKey],
        );
        return result.rows[0];
      });
      expect(row).toEqual({ response_status: 204, response_body: null });
      expect(await auditCount(user.userId, 'ledger.tag.delete')).toBe(1);

      const missingKey = await user.client.post('/api/v1/tags', { name: 'NoKey' });
      expect(missingKey.status).toBe(400);
      expect(missingKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });
  });
});
