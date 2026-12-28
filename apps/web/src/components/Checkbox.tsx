import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx, ERROR_CLASSES, HINT_CLASSES, useFieldIds } from './field-utils';
import { FieldError } from './FieldError';

export interface CheckboxProps
  extends Omit<ComponentPropsWithRef<'input'>, 'id' | 'type' | 'aria-invalid' | 'aria-describedby'> {
  readonly id?: string | undefined;
  readonly label: ReactNode;
  readonly hint?: string | undefined;
  readonly error?: string | null | undefined;
  readonly containerClassName?: string | undefined;
}

export function Checkbox({
  id,
  label,
  hint,
  error,
  className,
  containerClassName,
  ...rest
}: CheckboxProps) {
  const ids = useFieldIds(id, hint, error);
  return (
    <div className={cx('space-y-1', containerClassName)}>
      <div className="flex items-start gap-2.5">
        <input
          {...rest}
          id={ids.inputId}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={ids.describedBy}
          className={cx(
            'mt-0.5 size-4 shrink-0 rounded border-slate-400 accent-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:border-slate-500 dark:accent-emerald-500 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-slate-900',
            className,
          )}
        />
        <label htmlFor={ids.inputId} className="text-sm text-slate-800 dark:text-slate-200">
          {label}
        </label>
      </div>
      {hint !== undefined && hint !== '' ? (
        <p id={ids.hintId} className={cx(HINT_CLASSES, 'pl-6')}>
          {hint}
        </p>
      ) : null}
      <div className="pl-6">
        <FieldError id={ids.errorId} message={error} className={ERROR_CLASSES} />
      </div>
    </div>
  );
}
