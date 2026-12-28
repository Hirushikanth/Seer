// Error copy and server field-error mapping for account mutations. Branching is on stable
// error codes/status, never on message text (docs/planning/07-API-Contract.md section 4).
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';

export type AccountErrorContext =
  | 'create'
  | 'edit'
  | 'archive'
  | 'unarchive'
  | 'delete'
  | 'openingBalance'
  | 'removeOpeningBalance';

export function accountErrorText(error: unknown, context: AccountErrorContext): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    switch (error.code) {
      case 'NAME_TAKEN':
        return 'You already have an account with that name. Choose a different name.';
      case 'OPENING_BALANCE_EXISTS':
        return 'This account already has an opening balance. Correct or remove it instead of adding another.';
      case 'ACCOUNT_NOT_EMPTY':
        if (context === 'archive') {
          return 'This account can only be archived when its balance is zero. Adjust or move the remaining balance first.';
        }
        if (context === 'delete') {
          return 'This account has postings, so it cannot be deleted. You can archive it instead.';
        }
        return 'This account is not empty.';
      case 'RESOURCE_IN_USE':
        return context === 'delete'
          ? 'This account is still in use and cannot be deleted.'
          : 'This account is still in use.';
      case 'ACCOUNT_ARCHIVED':
        return context === 'openingBalance' || context === 'removeOpeningBalance'
          ? 'This account is archived. Unarchive it before changing its opening balance.'
          : 'This account is archived. Unarchive it before making changes.';
      case 'NOT_FOUND':
        return 'This account no longer exists. Refresh the accounts list and try again.';
      default:
        break;
    }
  }
  return apiErrorMessage(error);
}

export interface FieldErrorCollection {
  readonly mapped: Readonly<Record<string, string>>;
  readonly hasUnmapped: boolean;
}

/**
 * Maps API field paths (e.g. "openingBalance.amountOwed") onto local form error keys.
 * Paths missing from the map are reported as unmapped so the caller can show the envelope
 * message in a form-level Alert instead of hiding the error.
 */
export function collectFieldErrors(
  error: unknown,
  paths: Readonly<Record<string, string>>,
): FieldErrorCollection {
  if (!isApiError(error)) return { mapped: {}, hasUnmapped: true };
  const mapped: Record<string, string> = {};
  let hasUnmapped = false;
  for (const field of error.fields) {
    const localKey = paths[field.path];
    if (localKey === undefined) {
      hasUnmapped = true;
      continue;
    }
    if (mapped[localKey] === undefined) mapped[localKey] = field.message;
  }
  return { mapped, hasUnmapped };
}

/**
 * Network failures (status 0) and 5xx responses are safe to retry with the same
 * Idempotency-Key; 4xx outcomes should be re-validated and submitted with a fresh key.
 */
export function isRetryableWithSameKey(error: unknown): boolean {
  return isApiError(error) && (error.status === 0 || error.status >= 500);
}
