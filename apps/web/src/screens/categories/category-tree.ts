// Pure helpers for the category hierarchy: active tree building, parent-option filtering
// (same-kind + cycle prevention) and display paths. No React or network access.
import type { SelectOption } from '../../components';
import type { Category, CategoryKind } from '../../lib/ledger-types';

export const CATEGORY_KINDS: readonly CategoryKind[] = ['EXPENSE', 'INCOME'];

export interface CategoryTreeNode {
  readonly category: Category;
  readonly children: readonly CategoryTreeNode[];
}

// Builds an active-category tree for one kind, preserving the server's order
// (built-ins first, then name). A category whose parent is missing or archived is shown as a
// root so nothing is ever hidden. Malformed cycles are broken defensively.
export function buildActiveTree(
  categories: readonly Category[],
  kind: CategoryKind,
): readonly CategoryTreeNode[] {
  const active = categories.filter(
    (category) => category.archivedAt === null && category.kind === kind,
  );
  const activeIds = new Set(active.map((category) => category.id));
  const childrenByParent = new Map<string, Category[]>();
  const roots: Category[] = [];

  for (const category of active) {
    if (category.parentId !== null && activeIds.has(category.parentId)) {
      const siblings = childrenByParent.get(category.parentId) ?? [];
      siblings.push(category);
      childrenByParent.set(category.parentId, siblings);
    } else {
      roots.push(category);
    }
  }

  const toNode = (category: Category, ancestors: ReadonlySet<string>): CategoryTreeNode => {
    if (ancestors.has(category.id)) return { category, children: [] };
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(category.id);
    const children = (childrenByParent.get(category.id) ?? []).map((child) =>
      toNode(child, nextAncestors),
    );
    return { category, children };
  };

  return roots.map((root) => toNode(root, new Set()));
}

// Every descendant id of rootId (not including rootId itself), across archived and active rows.
export function collectDescendantIds(
  categories: readonly Category[],
  rootId: string,
): ReadonlySet<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const category of categories) {
    if (category.parentId === null) continue;
    const children = childrenByParent.get(category.parentId) ?? [];
    children.push(category.id);
    childrenByParent.set(category.parentId, children);
  }

  const descendants = new Set<string>();
  const queue: string[] = [rootId];
  for (;;) {
    const current = queue.shift();
    if (current === undefined) break;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (childId === rootId || descendants.has(childId)) continue;
      descendants.add(childId);
      queue.push(childId);
    }
  }
  return descendants;
}

// Human-readable disambiguating label: "Parent / Child" plus "(built-in)" for seeded rows.
export function categoryPath(categories: readonly Category[], category: Category): string {
  const byId = new Map(categories.map((item) => [item.id, item] as const));
  const names: string[] = [];
  const seen = new Set<string>();
  let current: Category | undefined = category;
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  const path = names.join(' / ');
  return category.builtIn ? `${path} (built-in)` : path;
}

export interface ParentOptionFilter {
  readonly kind: CategoryKind;
  readonly excludeId?: string | undefined;
  readonly allowArchived: boolean;
}

// Parent choices: same kind only, active unless archived parents are explicitly allowed, and
// never the category itself or any of its descendants (client-side cycle guard; the server
// still backstops with 422 CATEGORY_CYCLE).
export function parentOptionsFor(
  categories: readonly Category[],
  filter: ParentOptionFilter,
): readonly SelectOption[] {
  const excluded = new Set<string>();
  if (filter.excludeId !== undefined) {
    excluded.add(filter.excludeId);
    for (const id of collectDescendantIds(categories, filter.excludeId)) excluded.add(id);
  }
  return categories
    .filter(
      (category) =>
        category.kind === filter.kind &&
        !excluded.has(category.id) &&
        (filter.allowArchived || category.archivedAt === null),
    )
    .map((category) => ({ value: category.id, label: categoryPath(categories, category) }));
}
