import type { ReactNode } from 'react';
import { ConfirmDialog as SharedConfirmDialog } from '../../components';
import { MutationErrorAlert } from './MutationErrorAlert';
import type { BudgetErrorContext } from './budget-payload';

export interface ConfirmDialogProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly children?: ReactNode;
  readonly confirmLabel: string;
  readonly confirmVariant?: 'primary' | 'danger' | undefined;
  readonly errorContext: BudgetErrorContext;
  readonly onCancel: () => void;
  /** Resolves on success (the caller closes the dialog); rejects so the error can be shown. */
  readonly onConfirm: () => Promise<void>;
}

// Budget confirmation dialog: delegates the focus-trap/dialog shell to the shared ConfirmDialog
// and renders budget-specific error copy inline.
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
  return (
    <SharedConfirmDialog
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      confirmVariant={confirmVariant}
      onCancel={onCancel}
      onConfirm={onConfirm}
      renderError={(error) => <MutationErrorAlert error={error} context={errorContext} />}
    >
      {children}
    </SharedConfirmDialog>
  );
}
