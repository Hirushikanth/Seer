import { useRef, useState, type ReactNode } from 'react';
import { describeRateLimit, apiErrorMessage, apiErrorRequestId, isApiError } from '../lib/api-client';
import { Alert } from './Alert';
import { Button } from './Button';
import { Dialog } from './Dialog';

export interface ConfirmDialogProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly children?: ReactNode;
  readonly confirmLabel: string;
  readonly pendingLabel?: string | undefined;
  readonly confirmVariant?: 'primary' | 'danger' | undefined;
  readonly onCancel: () => void;
  /** Resolves on success (the caller closes the dialog); rejects so the error can be shown. */
  readonly onConfirm: () => Promise<void>;
  /**
   * Inline error renderer for a rejected onConfirm. When omitted, the shared dialog shows an
   * Alert with the API message, Retry-After text for 429 and the request reference.
   */
  readonly renderError?: ((error: unknown) => ReactNode) | undefined;
  readonly errorTitle?: string | undefined;
}

// Shared confirmation dialog for destructive or state-changing actions. Focus starts on Cancel
// for safety, Tab stays trapped by Dialog, Escape cancels unless a request is running, and a
// rejected confirm is shown inline instead of closing the dialog. The dialog stays open on
// failure; a resolved onConfirm is expected to close it (typically in the caller's handler).
export function ConfirmDialog({
  title,
  description,
  children,
  confirmLabel,
  pendingLabel,
  confirmVariant = 'danger',
  onCancel,
  onConfirm,
  renderError,
  errorTitle = 'That action did not complete',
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

  const requestId = apiErrorRequestId(error);
  const message =
    isApiError(error) && (error.status === 429 || error.code === 'RATE_LIMITED')
      ? describeRateLimit(error)
      : apiErrorMessage(error, 'That action did not complete. Please try again.');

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
            {loading && pendingLabel !== undefined ? pendingLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {children}
        {error !== null ? (
          renderError !== undefined ? (
            renderError(error)
          ) : (
            <Alert variant="error" title={errorTitle}>
              <p>{message}</p>
              {requestId !== null ? (
                <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
              ) : null}
            </Alert>
          )
        ) : null}
      </div>
    </Dialog>
  );
}
