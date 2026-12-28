import { useRef, useState, type ReactNode } from 'react';
import { Button, Dialog } from '../../components';
import { MutationErrorAlert } from './MutationErrorAlert';
import type { AccountErrorContext } from './account-errors';

export interface ConfirmDialogProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly children?: ReactNode;
  readonly confirmLabel: string;
  readonly confirmVariant?: 'primary' | 'danger' | undefined;
  readonly errorContext: AccountErrorContext;
  readonly onCancel: () => void;
  /** Resolves on success (the caller closes the dialog); rejects so the error can be shown. */
  readonly onConfirm: () => Promise<void>;
}

// Confirmation dialog for archive/unarchive/delete/remove actions. Focus starts on Cancel for
// destructive safety, Tab stays trapped by Dialog, Escape cancels unless a request is running,
// and a rejected confirm (e.g. 409 ACCOUNT_NOT_EMPTY or 429) is shown inline as an Alert.
export function ConfirmDialog({
  title,
  description,
  children,
  confirmLabel,
  confirmVariant = 'danger',
  errorContext,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  async function handleConfirm(): Promise<void> {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      await onConfirm();
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!loading) onCancel();
      }}
      title={title}
      description={description}
      initialFocusRef={cancelRef}
      size="sm"
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={onCancel} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant={confirmVariant}
            loading={loading}
            onClick={() => {
              void handleConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {children}
        {error !== null ? <MutationErrorAlert error={error} context={errorContext} /> : null}
      </div>
    </Dialog>
  );
}
