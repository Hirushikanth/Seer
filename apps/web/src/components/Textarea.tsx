import type { ComponentPropsWithRef } from 'react';
import { cx, HINT_CLASSES, INPUT_CLASSES, LABEL_CLASSES, useFieldIds } from './field-utils';
import { FieldError } from './FieldError';

export interface TextareaProps
  extends Omit<ComponentPropsWithRef<'textarea'>, 'id' | 'aria-invalid' | 'aria-describedby'> {
  readonly id?: string | undefined;
  readonly label: string;
  readonly hint?: string | undefined;
  /** Validation message; when set the textarea is marked aria-invalid and described by the error. */
  readonly error?: string | null | undefined;
  readonly containerClassName?: string | undefined;
}

// Multi-line text control with the same label/hint/error wiring as TextField.
export function Textarea({
  id,
  label,
  hint,
  error,
  className,
  containerClassName,
  ...rest
}: TextareaProps) {
  const ids = useFieldIds(id, hint, error);
  return (
    <div className={cx('space-y-1.5', containerClassName)}>
      <label htmlFor={ids.inputId} className={LABEL_CLASSES}>
        {label}
      </label>
      <textarea
        {...rest}
        id={ids.inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.describedBy}
        className={cx(INPUT_CLASSES, 'min-h-24', className)}
      />
      {hint !== undefined && hint !== '' ? (
        <p id={ids.hintId} className={HINT_CLASSES}>
          {hint}
        </p>
      ) : null}
      <FieldError id={ids.errorId} message={error} />
    </div>
  );
}
