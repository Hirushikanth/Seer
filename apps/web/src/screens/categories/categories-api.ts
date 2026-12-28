// Screen-local API wrappers and query key for the category endpoints.
// All five mutations are starred endpoints (Idempotency-Key required).
import { useQuery } from '@tanstack/react-query';
import {
  apiDeleteIdempotent,
  apiGet,
  apiPatchIdempotent,
  apiPostIdempotent,
} from '../../lib/api-client';
import type {
  Category,
  CategoryCreateInput,
  CategoryList,
  CategoryUpdateInput,
} from '../../lib/ledger-types';

export const CATEGORIES_QUERY_KEY = ['categories'] as const;

// includeArchived=true so archived categories can be shown in their own section and
// unarchived/deleted from the UI; the API default (false) would hide them.
export function fetchCategories(): Promise<CategoryList> {
  return apiGet<CategoryList>('/categories', { query: { includeArchived: true } });
}

export function useCategories() {
  return useQuery({
    queryKey: CATEGORIES_QUERY_KEY,
    queryFn: fetchCategories,
  });
}

export async function createCategory(input: CategoryCreateInput): Promise<Category> {
  const result = await apiPostIdempotent<Category>('/categories', {
    name: input.name,
    kind: input.kind,
    parentId: input.parentId,
  });
  return result.data;
}

// PATCH /categories/{id} is starred; the shared helper generates a fresh key per call and
// sends the Idempotency-Key header.
export async function updateCategory(id: string, input: CategoryUpdateInput): Promise<Category> {
  const result = await apiPatchIdempotent<Category>(
    `/categories/${encodeURIComponent(id)}`,
    { name: input.name, kind: input.kind, parentId: input.parentId },
  );
  return result.data;
}

export async function archiveCategory(id: string): Promise<Category> {
  const result = await apiPostIdempotent<Category>(
    `/categories/${encodeURIComponent(id)}/archive`,
  );
  return result.data;
}

export async function unarchiveCategory(id: string): Promise<Category> {
  const result = await apiPostIdempotent<Category>(
    `/categories/${encodeURIComponent(id)}/unarchive`,
  );
  return result.data;
}

export async function deleteCategory(id: string): Promise<void> {
  await apiDeleteIdempotent<void>(`/categories/${encodeURIComponent(id)}`);
}
