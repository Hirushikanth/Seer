import type { ReactNode } from 'react';
import { cx } from './field-utils';

export type AlertVariant = 'info' | 'success' | 'warning' | 'error';

export interface AlertProps {
  readonly variant?: AlertVariant | undefined;
  readonly title?: string | undefined;
  readonly children?: ReactNode;
  readonly className?: string | undefined;
}

const VARIANT_CLASSES: Record<AlertVariant, string> = {
  info: 'border-sky-300 bg-sky-50 text-sky-950 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-100',
  success:
    'border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100',
  warning:
    'border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100',
  error: 'border-red-400 bg-red-50 text-red-950 dark:border-red-700 dark:bg-red-950 dark:text-red-100',
};

// Status message block. Errors and warnings are announced assertively (role="alert");
// informational and success messages politely (role="status").
export function Alert({ variant = 'info', title, children, className }: AlertProps) {
  const role = variant === 'error' || variant === 'warning' ? 'alert' : 'status';
  return (
    <div role={role} className={cx('rounded-lg border px-4 py-3 text-sm', VARIANT_CLASSES[variant], className)}>
      {title !== undefined ? <p className="font-semibold">{title}</p> : null}
      {children !== undefined ? <div className={title !== undefined ? 'mt-1' : undefined}>{children}</div> : null}
    </div>
  );
}
