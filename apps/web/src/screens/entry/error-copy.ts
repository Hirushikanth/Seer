// Human-readable presentation of API errors for the entry and drafts screens. Branches on the
// stable error code (never on message text) and keeps the server's request reference visible.
import {
  apiErrorMessage,
  apiErrorRequestId,
  describeRateLimit,
  isApiError,
} from '../../lib/api-client';

export interface ErrorPresentation {
  readonly title: string;
  readonly message: string;
  readonly requestId: string | null;
  readonly details: readonly string[];
}

const CODE_COPY: Readonly<Record<string, { readonly title: string; readonly message: string }>> = {
  ACCOUNT_ARCHIVED: {
    title: 'Account archived',
    message:
      'That account is archived and cannot be used for a new entry. Choose an active account and try again.',
  },
  CATEGORY_ARCHIVED: {
    title: 'Category archived',
    message:
      'One of the selected categories is archived and cannot be used here. Choose an active category and try again.',
  },
  TAG_ARCHIVED: {
    title: 'Tag archived',
    message: 'One of the selected tags is archived and cannot be attached. Remove it and try again.',
  },
  LINKED_REFUNDS_EXIST: {
    title: 'Linked refunds exist',
    message:
      'This transaction has linked refunds, so it cannot be corrected or reversed. Reverse the linked refunds first.',
  },
  PURCHASE_REVERSED: {
    title: 'Purchase reversed',
    message: 'That purchase has already been reversed, so it cannot be refunded.',
  },
  ALREADY_REVERSED: {
    title: 'Already reversed',
    message: 'This transaction has already been reversed and cannot be changed again.',
  },
  REFUND_BEFORE_PURCHASE: {
    title: 'Refund date too early',
    message: 'The refund date must be on or after the purchase date.',
  },
  REFUND_EXCEEDS_REMAINING: {
    title: 'Refund exceeds remaining amount',
    message: 'The refund exceeds the remaining refundable amount.',
  },
  REFUND_ORIGINAL_INVALID: {
    title: 'Not a valid purchase',
    message: 'Only a posted expense can be refunded.',
  },
  CURRENCY_MISMATCH: {
    title: 'Currency mismatch',
    message: 'Use an account and categories in the same currency as the original purchase.',
  },
  CATEGORY_KIND_MISMATCH: {
    title: 'Wrong category type',
    message: 'Choose a category that matches this entry type.',
  },
  CORRECTION_ORIGINAL_INVALID: {
    title: 'Not correctable',
    message:
      'This transaction cannot be corrected. Only posted entries that are not reversals or opening balances can be corrected.',
  },
  CORRECTION_TYPE_MISMATCH: {
    title: 'Type mismatch',
    message: 'The replacement must keep the original transaction type.',
  },
  REVERSAL_ORIGINAL_INVALID: {
    title: 'Not reversible',
    message: 'This transaction cannot be reversed.',
  },
  IDEMPOTENCY_KEY_REUSED: {
    title: 'Submission conflict',
    message: 'This submission key was already used for different content. Submit again to retry.',
  },
  PAYLOAD_TOO_LARGE: {
    title: 'Draft too large',
    message: 'This draft is larger than the 16 KB limit. Shorten notes or remove fields.',
  },
  DATE_OUT_OF_RANGE: {
    title: 'Date out of range',
    message: 'Choose a date between 2000-01-01 and today.',
  },
};

export interface PresentErrorOptions {
  /** Copy used when the resource returned 404 (for example an expired draft). */
  readonly notFoundMessage?: string | undefined;
  /** Include server field messages as detail lines (used for draft posting errors). */
  readonly includeFieldDetails?: boolean | undefined;
}

export function presentError(error: unknown, options: PresentErrorOptions = {}): ErrorPresentation {
  if (isApiError(error)) {
    const requestId = error.requestId;
    if (error.status === 429) {
      return {
        title: 'Too many requests',
        message: describeRateLimit(error),
        requestId,
        details: [],
      };
    }
    if (error.status === 404 || error.code === 'NOT_FOUND') {
      return {
        title: 'No longer available',
        message: options.notFoundMessage ?? 'That item could not be found. It may have expired or been removed.',
        requestId,
        details: [],
      };
    }
    const mapped = CODE_COPY[error.code];
    const details =
      options.includeFieldDetails === true && error.code === 'VALIDATION_FAILED'
        ? [...new Set(error.fields.map((field) => field.message))]
        : [];
    if (mapped !== undefined) {
      return { title: mapped.title, message: mapped.message, requestId, details };
    }
    return {
      title: 'Something went wrong',
      message: error.message || 'Something went wrong. Please try again.',
      requestId,
      details,
    };
  }
  return {
    title: 'Something went wrong',
    message: apiErrorMessage(error),
    requestId: apiErrorRequestId(error),
    details: [],
  };
}
