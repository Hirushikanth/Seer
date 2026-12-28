// Friendly copy for tag failures keyed on the stable API error code (never message text).
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';

export type TagAction = 'save' | 'archive' | 'unarchive' | 'delete';

export function tagErrorText(error: unknown, action: TagAction): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    switch (error.code) {
      case 'NAME_TAKEN':
        return 'That tag name is already in use. Choose a different name.';
      case 'RESOURCE_IN_USE':
        return action === 'delete'
          ? "This tag is used on at least one transaction, so it can't be deleted. You can archive it instead."
          : "This tag is used on at least one transaction, so it can't be renamed. You can archive it instead.";
      case 'TAG_ARCHIVED':
        return "This tag is archived. Archived tags can't be attached to new entries.";
      default:
        break;
    }
  }
  return apiErrorMessage(error);
}
