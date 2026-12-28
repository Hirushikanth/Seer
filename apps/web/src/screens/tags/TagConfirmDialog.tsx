import { Alert, ConfirmDialog as SharedConfirmDialog } from '../../components';
import { apiErrorRequestId } from '../../lib/api-client';
import { tagErrorText, type TagAction } from './tag-error';

export interface TagConfirmDialogProps {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingLabel: string;
  readonly variant: 'primary' | 'danger';
  readonly action: Exclude<TagAction, 'save'>;
  readonly onConfirm: () => Promise<void>;
  readonly onClose: () => void;
}

// Tag confirmation dialog: delegates the focus-trap/dialog shell to the shared ConfirmDialog,
// closes on success and shows tag-specific errors inline on failure.
export function TagConfirmDialog({
  title,
  description,
  confirmLabel,
  pendingLabel,
  variant,
  action,
  onConfirm,
  onClose,
}: TagConfirmDialogProps) {
  return (
    <SharedConfirmDialog
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      pendingLabel={pendingLabel}
      confirmVariant={variant}
      onCancel={onClose}
      onConfirm={async () => {
        await onConfirm();
        onClose();
      }}
      renderError={(error) => {
        const requestId = apiErrorRequestId(error);
        return (
          <Alert variant="error" title="That action did not complete">
            <p>{tagErrorText(error, action)}</p>
            {requestId !== null ? (
              <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
            ) : null}
          </Alert>
        );
      }}
    />
  );
}
