import { useRef, useState } from 'react';
import { Alert, Button, Dialog } from '../../components';
import { apiErrorRequestId } from '../../lib/api-client';
import { categoryErrorText, type CategoryAction } from './category-error';

export interface CategoryConfirmDialogProps {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingLabel: string;
  readonly variant: 'primary' | 'danger';
  readonly action: Exclude<CategoryAction, 'save'>;
  readonly onConfirm: () => Promise<void>;
  readonly onClose: () => void;
}

// Confirmation dialog for archive, unarchive and delete. Stays open on failure so the stable
// server error (e.g. 409 CATEGORY_HAS_ACTIVE_CHILDREN) is shown in context with its reference.
export function CategoryConfirmDialog({
  title,
  description,
  confirmLabel,
  pendingLabel,
  variant,
  action,
  onConfirm,
  onClose,
}: CategoryConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const requestId = apiErrorRequestId(error);

  const requestClose = (): void => {
    if (!pending) onClose();
  };

  const handleConfirm = async (): Promise<void> => {
    if (pending) return;
    setPending(true);
    setError(null);
    let failed = false;
    try {
      await onConfirm();
    } catch (caught) {
      failed = true;
      setError(caught);
    } finally {
      setPending(false);
    }
    if (!failed) onClose();
  };

  return (
    <Dialog
      open
      onClose={requestClose}
      title={title}
      description={description}
      initialFocusRef={cancelRef}
      size="sm"
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={requestClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant={variant} onClick={() => void handleConfirm()} loading={pending}>
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </>
      }
    >
      {error !== null ? (
        <Alert variant="error" title="That action did not complete">
          <p>{categoryErrorText(error, action)}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
    </Dialog>
  );
}
