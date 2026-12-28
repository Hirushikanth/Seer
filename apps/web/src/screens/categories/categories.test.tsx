import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPatchIdempotent,
  apiPostIdempotent,
} from '../../lib/api-client';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import CategoriesScreen from './index';
import type { Category, CategoryKind } from '../../lib/ledger-types';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPatchIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

function catId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const BUILT_IN_DEFS: readonly (readonly [string, CategoryKind, string])[] = [
  ['Salary', 'INCOME', 'income_salary'],
  ['Business', 'INCOME', 'income_business'],
  ['Interest', 'INCOME', 'income_interest'],
  ['Other income', 'INCOME', 'income_other'],
  ['Food', 'EXPENSE', 'expense_food'],
  ['Transport', 'EXPENSE', 'expense_transport'],
  ['Housing', 'EXPENSE', 'expense_housing'],
  ['Utilities', 'EXPENSE', 'expense_utilities'],
  ['Health', 'EXPENSE', 'expense_health'],
  ['Education', 'EXPENSE', 'expense_education'],
  ['Entertainment', 'EXPENSE', 'expense_entertainment'],
  ['Shopping', 'EXPENSE', 'expense_shopping'],
  ['Personal care', 'EXPENSE', 'expense_personal_care'],
  ['Bank charges', 'EXPENSE', 'expense_bank_charges'],
  ['Other expense', 'EXPENSE', 'expense_other'],
];

const BUILT_INS: readonly Category[] = BUILT_IN_DEFS.map(([name, kind, systemKey], index) => ({
  id: catId(index + 1),
  name,
  kind,
  parentId: null,
  archivedAt: null,
  systemKey,
  builtIn: true,
}));

function builtIn(name: string): Category {
  const found = BUILT_INS.find((category) => category.name === name);
  if (found === undefined) throw new Error(`missing built-in ${name}`);
  return found;
}

const ARCHIVED_AT = '2026-06-01T00:00:00.000Z';

const SUBSCRIPTIONS: Category = {
  id: catId(101),
  name: 'Subscriptions',
  kind: 'EXPENSE',
  parentId: null,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

const STREAMING: Category = {
  id: catId(102),
  name: 'Streaming',
  kind: 'EXPENSE',
  parentId: SUBSCRIPTIONS.id,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

const MUSIC: Category = {
  id: catId(103),
  name: 'Music',
  kind: 'EXPENSE',
  parentId: SUBSCRIPTIONS.id,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

const TRAVEL: Category = {
  id: catId(104),
  name: 'Travel',
  kind: 'EXPENSE',
  parentId: null,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

const FREELANCE: Category = {
  id: catId(105),
  name: 'Freelance',
  kind: 'INCOME',
  parentId: null,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

const OLD_HOBBY: Category = {
  id: catId(106),
  name: 'Old hobby',
  kind: 'EXPENSE',
  parentId: null,
  archivedAt: ARCHIVED_AT,
  systemKey: null,
  builtIn: false,
};

const OLD_HOBBY_SUPPLIES: Category = {
  id: catId(107),
  name: 'Old hobby supplies',
  kind: 'EXPENSE',
  parentId: OLD_HOBBY.id,
  archivedAt: ARCHIVED_AT,
  systemKey: null,
  builtIn: false,
};

const ALL_CATEGORIES: readonly Category[] = [
  ...BUILT_INS,
  SUBSCRIPTIONS,
  STREAMING,
  MUSIC,
  TRAVEL,
  FREELANCE,
  OLD_HOBBY,
  OLD_HOBBY_SUPPLIES,
];

function idempotentResult<T>(data: T) {
  return { data, idempotencyKey: 'test-idempotency-key-0001', replayed: false };
}

function renderCategories() {
  const queryClient = createTestQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <main>
        <CategoriesScreen />
      </main>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient, invalidateSpy };
}

async function renderLoaded() {
  const rendered = renderCategories();
  await screen.findByRole('heading', { name: 'Active categories' });
  return rendered;
}

function openCreateDialog(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'New category' }));
  return screen.getByRole('dialog', { name: 'New category' });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPatchIdempotent).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
  vi.mocked(apiGet).mockResolvedValue({ items: ALL_CATEGORIES });
});

describe('CategoriesScreen listing', () => {
  it('shows loading while the list request is pending', () => {
    vi.mocked(apiGet).mockReturnValue(new Promise(() => undefined));
    renderCategories();
    expect(screen.getByText('Loading categories…')).toBeInTheDocument();
  });

  it('shows error state with 429 retry messaging and retries', async () => {
    vi.mocked(apiGet)
      .mockRejectedValueOnce(
        new ApiError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many requests.',
          requestId: 'req-list',
          retryAfterSeconds: 20,
        }),
      )
      .mockResolvedValueOnce({ items: ALL_CATEGORIES });
    renderCategories();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 20 seconds.');
    expect(alert).toHaveTextContent('Reference: req-list');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Active categories' })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('shows an empty state when no categories exist', async () => {
    vi.mocked(apiGet).mockResolvedValue({ items: [] });
    renderCategories();
    expect(await screen.findByRole('heading', { name: 'No categories yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New category' })).toBeInTheDocument();
  });

  it('lists built-ins as read-only, nests subcategories and separates archived categories', async () => {
    renderCategories();
    await screen.findByRole('heading', { name: 'Active categories' });
    expect(apiGet).toHaveBeenCalledWith('/categories', { query: { includeArchived: true } });

    // All 15 built-ins carry the Built-in badge, show their system key and have no actions.
    expect(screen.getAllByText('Built-in')).toHaveLength(15);
    for (const category of BUILT_INS) {
      const row = (screen.getByText(category.name).closest('li') as HTMLElement) ?? null;
      expect(row).not.toBeNull();
      expect(within(row).getByText(category.systemKey ?? '')).toBeInTheDocument();
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Edit Food' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Salary' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive Housing' })).not.toBeInTheDocument();

    // Custom categories expose edit/archive/delete; subcategories are nested under parents.
    expect(screen.getByRole('button', { name: 'Edit Subscriptions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive Subscriptions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Subscriptions' })).toBeInTheDocument();
    const subscriptionsItem = screen.getByText('Subscriptions').closest('li') as HTMLElement;
    const streamingItem = screen.getByText('Streaming').closest('li') as HTMLElement;
    expect(subscriptionsItem.contains(streamingItem)).toBe(true);
    expect(streamingItem.parentElement?.tagName).toBe('UL');
    expect(screen.getByText('Music').closest('li')?.parentElement?.tagName).toBe('UL');

    // Archived categories live in their own section with unarchive/delete and parent info.
    const archivedSection = screen
      .getByRole('heading', { name: 'Archived categories' })
      .closest('section') as HTMLElement;
    expect(within(archivedSection).getByText('Old hobby')).toBeInTheDocument();
    expect(within(archivedSection).getByText('Old hobby supplies')).toBeInTheDocument();
    expect(within(archivedSection).getByText('Parent: Old hobby')).toBeInTheDocument();
    expect(
      within(archivedSection).getByRole('button', { name: 'Unarchive Old hobby' }),
    ).toBeInTheDocument();
    expect(
      within(archivedSection).getByRole('button', { name: 'Delete Old hobby supplies' }),
    ).toBeInTheDocument();
    const activeSection = screen
      .getByRole('heading', { name: 'Active categories' })
      .closest('section') as HTMLElement;
    expect(within(activeSection).queryByText('Old hobby')).not.toBeInTheDocument();

    expect(
      screen.getByText(/stay usable for linked refunds and reversals, but not for new entries or budgets/),
    ).toBeInTheDocument();

    await expectNoA11yViolations(document.body);
  });
});

describe('CategoriesScreen create', () => {
  it('creates a custom category with the exact contract payload and refreshes the list', async () => {
    const created: Category = {
      id: catId(200),
      name: 'Bonuses',
      kind: 'INCOME',
      parentId: builtIn('Salary').id,
      archivedAt: null,
      systemKey: null,
      builtIn: false,
    };
    vi.mocked(apiPostIdempotent).mockResolvedValue(idempotentResult(created));
    const { invalidateSpy } = await renderLoaded();

    const dialog = openCreateDialog();
    const nameInput = within(dialog).getByLabelText('Name');
    expect(nameInput).toHaveFocus();
    fireEvent.change(nameInput, { target: { value: '  Bonuses  ' } });
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'INCOME' } });
    fireEvent.change(within(dialog).getByLabelText('Parent category'), {
      target: { value: builtIn('Salary').id },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));

    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith('/categories', {
        name: 'Bonuses',
        kind: 'INCOME',
        parentId: builtIn('Salary').id,
      }),
    );
    const payload = vi.mocked(apiPostIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['kind', 'name', 'parentId']);
    for (const value of Object.values(payload)) {
      expect(['string', 'object']).toContain(typeof value);
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['categories'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Category created.')).toBeInTheDocument();
  });

  it('validates the name and sends parentId null for a top-level category', async () => {
    vi.mocked(apiPostIdempotent).mockResolvedValue(
      idempotentResult({
        id: catId(201),
        name: 'Gifts',
        kind: 'EXPENSE',
        parentId: null,
        archivedAt: null,
        systemKey: null,
        builtIn: false,
      }),
    );
    await renderLoaded();
    const dialog = openCreateDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));
    expect(within(dialog).getByText('This field is required.')).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'x'.repeat(101) } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));
    expect(within(dialog).getByText('Must be 1-100 characters.')).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Gifts' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));
    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith('/categories', {
        name: 'Gifts',
        kind: 'EXPENSE',
        parentId: null,
      }),
    );
  });

  it('offers only same-kind active parents and clears an incompatible parent when kind changes', async () => {
    await renderLoaded();
    const dialog = openCreateDialog();
    const parentSelect = within(dialog).getByLabelText('Parent category');

    // Default kind is EXPENSE: expense categories only, no income, no archived.
    expect(within(parentSelect).getByRole('option', { name: 'Food (built-in)' })).toBeInTheDocument();
    expect(within(parentSelect).getByRole('option', { name: 'Subscriptions' })).toBeInTheDocument();
    expect(within(parentSelect).queryByRole('option', { name: /Salary/ })).not.toBeInTheDocument();
    expect(within(parentSelect).queryByRole('option', { name: /Freelance/ })).not.toBeInTheDocument();
    expect(within(parentSelect).queryByRole('option', { name: /Old hobby/ })).not.toBeInTheDocument();

    fireEvent.change(parentSelect, { target: { value: SUBSCRIPTIONS.id } });
    expect((parentSelect as HTMLSelectElement).value).toBe(SUBSCRIPTIONS.id);

    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'INCOME' } });
    expect((parentSelect as HTMLSelectElement).value).toBe('');
    expect(within(parentSelect).getByRole('option', { name: 'Salary (built-in)' })).toBeInTheDocument();
    expect(within(parentSelect).getByRole('option', { name: 'Freelance' })).toBeInTheDocument();
    expect(within(parentSelect).queryByRole('option', { name: /Food/ })).not.toBeInTheDocument();
    expect(within(parentSelect).queryByRole('option', { name: /Subscriptions/ })).not.toBeInTheDocument();
  });

  it('shows NAME_TAKEN as an alert and keeps the dialog open', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'NAME_TAKEN',
        message: 'That name is already taken.',
        requestId: 'req-taken',
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    const dialog = openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Food' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'That name is already taken for this category kind and parent. Choose a different name.',
    );
    expect(alert).toHaveTextContent('Reference: req-taken');
    expect(screen.getByRole('dialog', { name: 'New category' })).toBeInTheDocument();
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it('maps server validation field errors onto the name and parent fields', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          { path: 'name', code: 'INVALID_LENGTH', message: 'Name must be 1-100 characters.' },
          { path: 'parentId', code: 'INVALID_FORMAT', message: 'Parent must be a category UUID.' },
        ],
      }),
    );
    await renderLoaded();
    const dialog = openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'New category' } });
    fireEvent.change(within(dialog).getByLabelText('Parent category'), {
      target: { value: builtIn('Food').id },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));

    expect(await within(dialog).findByText('Name must be 1-100 characters.')).toBeInTheDocument();
    expect(within(dialog).getByText('Parent must be a category UUID.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText('Parent category')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('CategoriesScreen edit', () => {
  it('excludes the category itself and its descendants from parent options when reparenting', async () => {
    vi.mocked(apiPatchIdempotent).mockResolvedValue(
      idempotentResult({
        ...SUBSCRIPTIONS,
        name: 'Home subscriptions',
        parentId: TRAVEL.id,
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Subscriptions' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit category' });
    const nameInput = within(dialog).getByLabelText('Name') as HTMLInputElement;
    expect(nameInput.value).toBe('Subscriptions');
    const parentSelect = within(dialog).getByLabelText('Parent category') as HTMLSelectElement;
    expect(parentSelect.value).toBe('');

    const labels = within(parentSelect)
      .getAllByRole('option')
      .map((option) => option.textContent ?? '');
    expect(labels).toContain('Travel');
    expect(labels).toContain('Food (built-in)');
    const joined = labels.join('|');
    expect(joined).not.toContain('Subscriptions');
    expect(joined).not.toContain('Streaming');
    expect(joined).not.toContain('Music');
    expect(joined).not.toContain('Old hobby');

    fireEvent.change(nameInput, { target: { value: 'Home subscriptions' } });
    fireEvent.change(parentSelect, { target: { value: TRAVEL.id } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiPatchIdempotent).toHaveBeenCalledWith(
        `/categories/${SUBSCRIPTIONS.id}`,
        { name: 'Home subscriptions', kind: 'EXPENSE', parentId: TRAVEL.id },
      ),
    );
    const body = vi.mocked(apiPatchIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['kind', 'name', 'parentId']);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['categories'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Category updated.')).toBeInTheDocument();
  });

  it('surfaces 409 CATEGORY_IN_USE plainly when changing the kind of a category in use', async () => {
    vi.mocked(apiPatchIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'CATEGORY_IN_USE',
        message: 'Category is in use.',
        requestId: 'req-in-use',
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Travel' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit category' });
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'INCOME' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This category is in use. Categories with entries, subcategories or budgets keep their kind, so it cannot be changed.',
    );
    expect(alert).toHaveTextContent('Reference: req-in-use');
    expect(apiPatchIdempotent).toHaveBeenCalledWith(
      `/categories/${TRAVEL.id}`,
      { name: 'Travel', kind: 'INCOME', parentId: null },
    );
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Edit category' })).toBeInTheDocument();
  });
});

describe('CategoriesScreen archive, unarchive and delete', () => {
  it('surfaces the children-first rule and 409 CATEGORY_HAS_ACTIVE_CHILDREN on archive', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'CATEGORY_HAS_ACTIVE_CHILDREN',
        message: 'Category has active children.',
        requestId: 'req-children',
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    expect(
      screen.getByText('Has active subcategories — archive them before archiving this category.'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Archive Subscriptions' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive Subscriptions?' });
    expect(within(dialog).getByText(/Subcategories must be archived first/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive category' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This category still has active subcategories. Archive or move them first, then archive this category.',
    );
    expect(alert).toHaveTextContent('Reference: req-children');
    expect(apiPostIdempotent).toHaveBeenCalledWith(`/categories/${SUBSCRIPTIONS.id}/archive`);
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Archive Subscriptions?' })).toBeInTheDocument();
  });

  it('archives a leaf category with an idempotent POST and refetches the list', async () => {
    vi.mocked(apiPostIdempotent).mockResolvedValue(
      idempotentResult({ ...STREAMING, archivedAt: '2026-12-28T00:00:00.000Z' }),
    );
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Archive Streaming' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Archive Streaming?' })).getByRole('button', {
        name: 'Archive category',
      }),
    );

    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(`/categories/${STREAMING.id}/archive`),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['categories'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Category archived.')).toBeInTheDocument();
  });

  it('surfaces 409 CATEGORY_PARENT_ARCHIVED when unarchiving under an archived parent', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'CATEGORY_PARENT_ARCHIVED',
        message: 'Parent category is archived.',
        requestId: 'req-parent',
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    const archivedSection = screen
      .getByRole('heading', { name: 'Archived categories' })
      .closest('section') as HTMLElement;
    expect(
      within(archivedSection).getByText(
        'Parent category is archived — restore the parent before unarchiving this category.',
      ),
    ).toBeInTheDocument();

    fireEvent.click(
      within(archivedSection).getByRole('button', { name: 'Unarchive Old hobby supplies' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Unarchive Old hobby supplies?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unarchive category' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      "This category's parent is archived. Unarchive the parent first, then unarchive this category.",
    );
    expect(alert).toHaveTextContent('Reference: req-parent');
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      `/categories/${OLD_HOBBY_SUPPLIES.id}/unarchive`,
    );
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('unarchives a custom category and refetches the list', async () => {
    vi.mocked(apiPostIdempotent).mockResolvedValue(
      idempotentResult({ ...OLD_HOBBY, archivedAt: null }),
    );
    const { invalidateSpy } = await renderLoaded();
    const archivedSection = screen
      .getByRole('heading', { name: 'Archived categories' })
      .closest('section') as HTMLElement;
    fireEvent.click(within(archivedSection).getByRole('button', { name: 'Unarchive Old hobby' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Unarchive Old hobby?' })).getByRole('button', {
        name: 'Unarchive category',
      }),
    );
    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(`/categories/${OLD_HOBBY.id}/unarchive`),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['categories'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('surfaces 409 RESOURCE_IN_USE when deleting an in-use category', async () => {
    vi.mocked(apiDeleteIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'RESOURCE_IN_USE',
        message: 'Resource is in use.',
        requestId: 'req-delete',
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Travel' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Travel?' });
    expect(within(dialog).getByText(/Only unused custom categories/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete category' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This category is in use by entries, subcategories or budgets, so it cannot be deleted.',
    );
    expect(alert).toHaveTextContent('Reference: req-delete');
    expect(apiDeleteIdempotent).toHaveBeenCalledWith(`/categories/${TRAVEL.id}`);
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Delete Travel?' })).toBeInTheDocument();
  });

  it('deletes an unused custom category and refetches the list', async () => {
    vi.mocked(apiDeleteIdempotent).mockResolvedValue({
      data: undefined,
      idempotencyKey: 'test-idempotency-key-0001',
      replayed: false,
    });
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Travel' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete Travel?' })).getByRole('button', {
        name: 'Delete category',
      }),
    );
    await waitFor(() => expect(apiDeleteIdempotent).toHaveBeenCalledWith(`/categories/${TRAVEL.id}`));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['categories'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Category deleted.')).toBeInTheDocument();
  });

  it('shows 429 retry-after messaging when a mutation is rate limited', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429',
        retryAfterSeconds: 45,
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Archive Streaming' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive Streaming?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive category' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 45 seconds.');
    expect(alert).toHaveTextContent('Reference: req-429');
  });
});

describe('CategoriesScreen accessibility', () => {
  it('has no axe violations on the list or create dialog and traps keyboard focus', async () => {
    await renderLoaded();
    await expectNoA11yViolations(document.body);

    const trigger = screen.getByRole('button', { name: 'New category' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    expect(within(dialog).getByLabelText('Name')).toHaveFocus();
    await expectNoA11yViolations(document.body);

    const close = within(dialog).getByRole('button', { name: 'Close dialog' });
    const create = within(dialog).getByRole('button', { name: 'Create category' });
    create.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();
    close.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(create).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('renders a dialog with no axe violations when a confirm error is shown', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'CATEGORY_HAS_ACTIVE_CHILDREN',
        message: 'Category has active children.',
        requestId: 'req-children',
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Archive Subscriptions' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive Subscriptions?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive category' }));
    await within(dialog).findByRole('alert');
    await expectNoA11yViolations(document.body);
  });
});
