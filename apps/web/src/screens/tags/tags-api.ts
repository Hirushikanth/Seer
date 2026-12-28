// Screen-local API wrappers and query key for the tag endpoints.
// All five mutations are starred endpoints (Idempotency-Key required).
import { useQuery } from '@tanstack/react-query';
import {
  apiDeleteIdempotent,
  apiGet,
  apiPatchIdempotent,
  apiPostIdempotent,
} from '../../lib/api-client';
import type { Tag, TagList, TagWriteInput } from '../../lib/ledger-types';

export const TAGS_QUERY_KEY = ['tags'] as const;

// includeArchived=true so archived tags are listed in their own section for unarchive/delete;
// the API default (false) would hide them.
export function fetchTags(): Promise<TagList> {
  return apiGet<TagList>('/tags', { query: { includeArchived: true } });
}

export function useTags() {
  return useQuery({
    queryKey: TAGS_QUERY_KEY,
    queryFn: fetchTags,
  });
}

export async function createTag(input: TagWriteInput): Promise<Tag> {
  const result = await apiPostIdempotent<Tag>('/tags', { name: input.name });
  return result.data;
}

// PATCH /tags/{id} is starred; the shared helper generates a fresh key per call and sends the
// Idempotency-Key header.
export async function renameTag(id: string, input: TagWriteInput): Promise<Tag> {
  const result = await apiPatchIdempotent<Tag>(
    `/tags/${encodeURIComponent(id)}`,
    { name: input.name },
  );
  return result.data;
}

export async function archiveTag(id: string): Promise<Tag> {
  const result = await apiPostIdempotent<Tag>(`/tags/${encodeURIComponent(id)}/archive`);
  return result.data;
}

export async function unarchiveTag(id: string): Promise<Tag> {
  const result = await apiPostIdempotent<Tag>(`/tags/${encodeURIComponent(id)}/unarchive`);
  return result.data;
}

export async function deleteTag(id: string): Promise<void> {
  await apiDeleteIdempotent<void>(`/tags/${encodeURIComponent(id)}`);
}
