// Categories screen (#/categories): built-in read-only categories, custom categories with
// subcategory hierarchy, archive/unarchive (children first) and delete (unused only).
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  cx,
} from '../../components';
import {
  CATEGORIES_QUERY_KEY,
  archiveCategory,
  createCategory,
  deleteCategory,
  unarchiveCategory,
  updateCategory,
  useCategories,
} from './categories-api';
import { CategoryConfirmDialog } from './CategoryConfirmDialog';
import { CategoryFormDialog, type CategoryFormValues } from './CategoryFormDialog';
import {
  CATEGORY_KINDS,
  buildActiveTree,
  type CategoryTreeNode,
} from './category-tree';
import type { Category, CategoryKind } from '../../lib/ledger-types';

type CategoryDialog =
  | { readonly mode: 'create' }
  | { readonly mode: 'edit'; readonly category: Category }
  | { readonly mode: 'archive'; readonly category: Category }
  | { readonly mode: 'unarchive'; readonly category: Category }
  | { readonly mode: 'delete'; readonly category: Category };

type BadgeTone = 'income' | 'expense' | 'builtin' | 'archived';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  income:
    'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100',
  expense:
    'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100',
  builtin:
    'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
  archived:
    'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
};

function Badge({ tone, children }: { readonly tone: BadgeTone; readonly children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
        BADGE_CLASSES[tone],
      )}
    >
      {children}
    </span>
  );
}

function kindLabel(kind: CategoryKind): string {
  return kind === 'INCOME' ? 'Income' : 'Expense';
}

interface CategoryActionHandlers {
  readonly onEdit: (category: Category) => void;
  readonly onArchive: (category: Category) => void;
  readonly onUnarchive: (category: Category) => void;
  readonly onDelete: (category: Category) => void;
}

function CategoryActions({
  category,
  onEdit,
  onArchive,
  onUnarchive,
  onDelete,
}: CategoryActionHandlers & { readonly category: Category }) {
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        aria-label={`Edit ${category.name}`}
        onClick={() => onEdit(category)}
      >
        Edit
      </Button>
      {category.archivedAt === null ? (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Archive ${category.name}`}
          onClick={() => onArchive(category)}
        >
          Archive
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Unarchive ${category.name}`}
          onClick={() => onUnarchive(category)}
        >
          Unarchive
        </Button>
      )}
      <Button
        variant="danger"
        size="sm"
        aria-label={`Delete ${category.name}`}
        onClick={() => onDelete(category)}
      >
        Delete
      </Button>
    </>
  );
}

interface CategoryRowProps {
  readonly category: Category;
  readonly parentLabel?: string | null | undefined;
  readonly hint?: string | null | undefined;
  readonly actions?: ReactNode | undefined;
}

function CategoryRow({ category, parentLabel, hint, actions }: CategoryRowProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {category.name}
          </span>
          <Badge tone={category.kind === 'INCOME' ? 'income' : 'expense'}>
            {kindLabel(category.kind)}
          </Badge>
          {category.builtIn ? <Badge tone="builtin">Built-in</Badge> : null}
          {category.archivedAt !== null ? <Badge tone="archived">Archived</Badge> : null}
        </div>
        {category.systemKey !== null ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            System key: <code>{category.systemKey}</code>
          </p>
        ) : null}
        {parentLabel !== undefined && parentLabel !== null ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">Parent: {parentLabel}</p>
        ) : null}
        {hint !== undefined && hint !== null ? (
          <p className="text-xs text-amber-800 dark:text-amber-300">{hint}</p>
        ) : null}
      </div>
      {actions !== undefined ? (
        <div className="flex flex-wrap gap-2">{actions}</div>
      ) : null}
    </div>
  );
}

interface CategoryTreeItemProps extends CategoryActionHandlers {
  readonly node: CategoryTreeNode;
  readonly activeChildCounts: ReadonlyMap<string, number>;
}

function CategoryTreeItem({
  node,
  activeChildCounts,
  onEdit,
  onArchive,
  onUnarchive,
  onDelete,
}: CategoryTreeItemProps) {
  const { category, children } = node;
  const activeChildren = activeChildCounts.get(category.id) ?? 0;
  const showChildrenHint = !category.builtIn && activeChildren > 0;
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <CategoryRow
        category={category}
        hint={
          showChildrenHint
            ? 'Has active subcategories — archive them before archiving this category.'
            : null
        }
        actions={
          category.builtIn ? undefined : (
            <CategoryActions
              category={category}
              onEdit={onEdit}
              onArchive={onArchive}
              onUnarchive={onUnarchive}
              onDelete={onDelete}
            />
          )
        }
      />
      {children.length > 0 ? (
        <ul className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4 dark:border-slate-800">
          {children.map((child) => (
            <CategoryTreeItem
              key={child.category.id}
              node={child}
              activeChildCounts={activeChildCounts}
              onEdit={onEdit}
              onArchive={onArchive}
              onUnarchive={onUnarchive}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

interface CategorySectionsProps extends CategoryActionHandlers {
  readonly categories: readonly Category[];
}

function CategorySections({
  categories,
  onEdit,
  onArchive,
  onUnarchive,
  onDelete,
}: CategorySectionsProps) {
  const byId = new Map(categories.map((category) => [category.id, category] as const));
  const activeChildCounts = new Map<string, number>();
  for (const category of categories) {
    if (category.archivedAt === null && category.parentId !== null) {
      activeChildCounts.set(
        category.parentId,
        (activeChildCounts.get(category.parentId) ?? 0) + 1,
      );
    }
  }
  const activeKinds = CATEGORY_KINDS.map((kind) => ({
    kind,
    tree: buildActiveTree(categories, kind),
  })).filter((group) => group.tree.length > 0);
  const archived = categories.filter((category) => category.archivedAt !== null);

  return (
    <div className="space-y-6">
      <section aria-labelledby="active-categories-heading" className="space-y-4">
        <h2
          id="active-categories-heading"
          className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100"
        >
          Active categories
        </h2>
        {activeKinds.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-400">No active categories.</p>
        ) : (
          activeKinds.map((group) => (
            <div key={group.kind} className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {group.kind === 'INCOME' ? 'Income categories' : 'Expense categories'}
              </h3>
              <ul className="space-y-3">
                {group.tree.map((node) => (
                  <CategoryTreeItem
                    key={node.category.id}
                    node={node}
                    activeChildCounts={activeChildCounts}
                    onEdit={onEdit}
                    onArchive={onArchive}
                    onUnarchive={onUnarchive}
                    onDelete={onDelete}
                  />
                ))}
              </ul>
            </div>
          ))
        )}
      </section>

      {archived.length > 0 ? (
        <section aria-labelledby="archived-categories-heading" className="space-y-3">
          <h2
            id="archived-categories-heading"
            className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            Archived categories
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Archived categories stay usable for linked refunds and reversals, but not for new
            entries or budgets.
          </p>
          <ul className="space-y-3">
            {archived.map((category) => {
              const parent =
                category.parentId === null ? undefined : byId.get(category.parentId);
              const parentArchived = parent !== undefined && parent.archivedAt !== null;
              return (
                <li
                  key={category.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <CategoryRow
                    category={category}
                    parentLabel={parent?.name ?? null}
                    hint={
                      parentArchived
                        ? 'Parent category is archived — restore the parent before unarchiving this category.'
                        : null
                    }
                    actions={
                      <CategoryActions
                        category={category}
                        onEdit={onEdit}
                        onArchive={onArchive}
                        onUnarchive={onUnarchive}
                        onDelete={onDelete}
                      />
                    }
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export default function CategoriesScreen() {
  const queryClient = useQueryClient();
  const query = useCategories();
  const [dialog, setDialog] = useState<CategoryDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const categories = query.data?.items ?? [];
  const closeDialog = (): void => setDialog(null);
  const openDialog = (next: CategoryDialog): void => {
    setNotice(null);
    setDialog(next);
  };
  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY });
  };

  const handleCreate = async (values: CategoryFormValues): Promise<void> => {
    await createCategory(values);
    await refresh();
    setNotice('Category created.');
  };

  const handleUpdate = async (id: string, values: CategoryFormValues): Promise<void> => {
    await updateCategory(id, values);
    await refresh();
    setNotice('Category updated.');
  };

  const handleArchive = async (category: Category): Promise<void> => {
    await archiveCategory(category.id);
    await refresh();
    setNotice('Category archived.');
  };

  const handleUnarchive = async (category: Category): Promise<void> => {
    await unarchiveCategory(category.id);
    await refresh();
    setNotice('Category unarchived.');
  };

  const handleDelete = async (category: Category): Promise<void> => {
    await deleteCategory(category.id);
    await refresh();
    setNotice('Category deleted.');
  };

  const actionHandlers: CategoryActionHandlers = {
    onEdit: (category) => openDialog({ mode: 'edit', category }),
    onArchive: (category) => openDialog({ mode: 'archive', category }),
    onUnarchive: (category) => openDialog({ mode: 'unarchive', category }),
    onDelete: (category) => openDialog({ mode: 'delete', category }),
  };

  return (
    <section aria-labelledby="categories-heading" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1
            id="categories-heading"
            className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            Categories
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Categories group income and expenses. Built-in categories are read-only; custom
            categories can be renamed, moved, archived or deleted.
          </p>
        </div>
        <Button onClick={() => openDialog({ mode: 'create' })}>New category</Button>
      </div>

      <p className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
        Archived categories can&apos;t be used for new entries or budgets, but stay usable for
        linked refunds and reversals. Archive subcategories before their parent category.
      </p>

      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {query.isPending ? (
        <LoadingState label="Loading categories…" />
      ) : query.isError ? (
        <ErrorState
          title="Could not load categories"
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : categories.length === 0 ? (
        <EmptyState
          title="No categories yet"
          description="Create a custom category to start grouping entries."
        />
      ) : (
        <CategorySections categories={categories} {...actionHandlers} />
      )}

      {dialog?.mode === 'create' ? (
        <CategoryFormDialog
          mode="create"
          categories={categories}
          onSubmit={handleCreate}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'edit' ? (
        <CategoryFormDialog
          mode="edit"
          category={dialog.category}
          categories={categories}
          onSubmit={(values) => handleUpdate(dialog.category.id, values)}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'archive' ? (
        <CategoryConfirmDialog
          title={`Archive ${dialog.category.name}?`}
          description="Archived categories can't be used for new entries or budgets, but stay usable for linked refunds and reversals. Subcategories must be archived first."
          confirmLabel="Archive category"
          pendingLabel="Archiving…"
          variant="primary"
          action="archive"
          onConfirm={() => handleArchive(dialog.category)}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'unarchive' ? (
        <CategoryConfirmDialog
          title={`Unarchive ${dialog.category.name}?`}
          description="The category becomes available again for new entries and budgets. If its parent category is archived, unarchive the parent first."
          confirmLabel="Unarchive category"
          pendingLabel="Unarchiving…"
          variant="primary"
          action="unarchive"
          onConfirm={() => handleUnarchive(dialog.category)}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'delete' ? (
        <CategoryConfirmDialog
          title={`Delete ${dialog.category.name}?`}
          description="Only unused custom categories without subcategories or budgets can be deleted. This can't be undone."
          confirmLabel="Delete category"
          pendingLabel="Deleting…"
          variant="danger"
          action="delete"
          onConfirm={() => handleDelete(dialog.category)}
          onClose={closeDialog}
        />
      ) : null}
    </section>
  );
}
