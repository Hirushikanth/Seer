// Category DTOs and row shapes
// (docs/planning/07-API-Contract.md sections 7 "Categories and tags" and 8 DTOs).

export type CategoryKind = 'INCOME' | 'EXPENSE';

export const CATEGORY_KINDS: readonly CategoryKind[] = ['INCOME', 'EXPENSE'];

export interface CategoryDto {
  readonly id: string;
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
  readonly archivedAt: string | null;
  readonly systemKey: string | null;
  readonly builtIn: boolean;
}

export interface CategoryListDto {
  readonly items: readonly CategoryDto[];
}

export interface CategoryActor {
  readonly userId: string;
  readonly requestId: string;
}

export interface CategoryRow {
  readonly id: string;
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parent_id: string | null;
  readonly archived_at: Date | null;
  readonly system_key: string | null;
}
