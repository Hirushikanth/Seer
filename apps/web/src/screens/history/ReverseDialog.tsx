import { useRef, useState } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  apiErrorRequestId,
  apiErrorMessage,
  apiPostIdempotent,
  describeRateLimit,
  isApiError,
} from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import type { DateFormat } from '../../lib/types';
import type { TransactionDto } from '../../lib/ledger-types';

function reverseErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'ALREADY_REVERSED') {
      return 'This transaction has already been reversed. The list will refresh to show the reversal.';
    }
    if (error.code === 'LINKED_REFUNDS_EXIST') {
      return 'This purchase has linked refunds that are not reversed. Reverse its linked refunds first, then reverse the purchase.';
    }
    if (error.status === 429) return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not reverse the transaction. Please try again.');
}

export interface ReverseDialogProps {
  readonly transaction: TransactionDto | null;
  /** Stable key per confirm attempt so a retried request replays instead of reversing twice. */
  readonly idempotencyKey: string;
  readonly dateFormat: DateFormat;
  readonly onClose: () => void;
  readonly onReversed: (reversal: TransactionDto) => void;
  /** Called on 409 conflicts so the list can refresh (e.g. already reversed elsewhere). */
  readonly onConflict: () => void;
}

// Confirmation dialog for POST /transactions/{id}/reverse (an Idempotency-Key starred endpoint).
export function ReverseDialog({
  transaction,
  idempotencyKey,
  dateFormat,
  onClose,
  onReversed,
  onConflict,
}: ReverseDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  async function handleConfirm(): Promise<void> {
    if (transaction === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await apiPostIdempotent<TransactionDto>(
        `/transactions/${transaction.id}/reverse`,
        undefined,
        { idempotencyKey },
      );
      onReversed(result.data);
    } catch (caught) {
      setError(caught);
      if (
        isApiError(caught) &&
        (caught.code === 'ALREADY_REVERSED' || caught.code === 'LINKED_REFUNDS_EXIST')
      ) {
        onConflict();
      }
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={transaction !== null}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="Reverse transaction"
      initialFocusRef={cancelRef}
      footer={
        <>
          <Button
            ref={cancelRef}
            variant="secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={submitting}
            onClick={() => void handleConfirm()}
          >
            Reverse transaction
          </Button>
        </>
      }
    >
      {transaction !== null ? (
        <div className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
          {error !== null ? (
            <Alert variant="error" title="Could not reverse the transaction">
              <p>{reverseErrorMessage(error)}</p>
              {apiErrorRequestId(error) !== null ? (
                <p className="mt-1 text-xs opacity-80">Reference: {apiErrorRequestId(error)}</p>
              ) : null}
            </Alert>
          ) : null}
          <p>
            An exact mirror reversal will be posted with the same effective date (
            {formatDate(transaction.date, dateFormat)}). The original and the reversal both
            stay in your history.
          </p>
          <p>
            Purchases with unreversed linked refunds cannot be reversed. This cannot be undone.
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
