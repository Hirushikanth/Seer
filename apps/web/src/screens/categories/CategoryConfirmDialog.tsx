import { Alert, ConfirmDialog as SharedConfirmDialog } from '../../components';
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

// Category confirmation dialog: delegates the focus-trap/dialog shell to the shared
// ConfirmDialog, closes on success and shows category-specific errors inline on failure.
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
            <p>{categoryErrorText(error, action)}</p>
            {requestId !== null ? (
              <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
            ) : null}
          </Alert>
        );
      }}
    />
  );
}
