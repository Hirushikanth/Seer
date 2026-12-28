// Friendly copy for category failures keyed on the stable API error code (never message text).
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';

export type CategoryAction = 'save' | 'archive' | 'unarchive' | 'delete';

export function categoryErrorText(error: unknown, action: CategoryAction): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    switch (error.code) {
      case 'NAME_TAKEN':
        return 'That name is already taken for this category kind and parent. Choose a different name.';
      case 'CATEGORY_IN_USE':
        return 'This category is in use. Categories with entries, subcategories or budgets keep their kind, so it cannot be changed.';
      case 'CATEGORY_HAS_ACTIVE_CHILDREN':
        return 'This category still has active subcategories. Archive or move them first, then archive this category.';
      case 'CATEGORY_PARENT_ARCHIVED':
        return action === 'unarchive'
          ? "This category's parent is archived. Unarchive the parent first, then unarchive this category."
          : 'The chosen parent category is archived. Choose an active parent, or unarchive the parent first.';
      case 'CATEGORY_CYCLE':
        return 'A category cannot be moved under itself or one of its subcategories. Choose a different parent.';
      case 'CATEGORY_KIND_MISMATCH':
        return 'The parent category must be the same kind as this category.';
      case 'BUILT_IN_CATEGORY':
        return 'Built-in categories are read-only and cannot be changed.';
      case 'RESOURCE_IN_USE':
        return 'This category is in use by entries, subcategories or budgets, so it cannot be deleted.';
      case 'CATEGORY_ARCHIVED':
        return 'This category is archived. Archived categories stay usable for linked refunds and reversals, but not for new entries or budgets.';
      default:
        break;
    }
  }
  return apiErrorMessage(error);
}
