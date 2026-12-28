// Category DTOs and request shapes mirrored from
// apps/api/src/ledger/categories/category.types.ts and
// docs/planning/07-API-Contract.md sections 7 "Categories and built-ins" and 8 DTOs.

export type CategoryKind = 'INCOME' | 'EXPENSE';

export const CATEGORY_KINDS: readonly CategoryKind[] = ['EXPENSE', 'INCOME'];

export interface Category {
  readonly id: string;
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
  readonly archivedAt: string | null;
  readonly systemKey: string | null;
  readonly builtIn: boolean;
}

export interface CategoryList {
  readonly items: readonly Category[];
}

export interface CategoryCreateInput {
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
}

export interface CategoryUpdateInput {
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
}
