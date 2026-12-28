// Screen-local API wrappers and query key for the category endpoints.
// All five mutations are starred endpoints (Idempotency-Key required).
import { useQuery } from '@tanstack/react-query';
import {
  apiDeleteIdempotent,
  apiGet,
  apiPatch,
  apiPostIdempotent,
  newIdempotencyKey,
} from '../../lib/api-client';
import type {
  Category,
  CategoryCreateInput,
  CategoryList,
  CategoryUpdateInput,
} from './types';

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

// The shared client exposes apiPatch but not an apiPatchIdempotent helper yet. PATCH
// /categories/{id} is starred, so the key is sent explicitly through apiPatch's public
// header option (no shared-file edit needed).
export function updateCategory(id: string, input: CategoryUpdateInput): Promise<Category> {
  return apiPatch<Category>(
    `/categories/${encodeURIComponent(id)}`,
    { name: input.name, kind: input.kind, parentId: input.parentId },
    { headers: { 'Idempotency-Key': newIdempotencyKey() } },
  );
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
