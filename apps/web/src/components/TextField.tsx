import type { ComponentPropsWithRef } from 'react';
import { cx, HINT_CLASSES, INPUT_CLASSES, LABEL_CLASSES, useFieldIds } from './field-utils';
import { FieldError } from './FieldError';

export interface TextFieldProps
  extends Omit<ComponentPropsWithRef<'input'>, 'id' | 'aria-invalid' | 'aria-describedby'> {
  readonly id?: string | undefined;
  readonly label: string;
  readonly hint?: string | undefined;
  /** Validation message; when set the input is marked aria-invalid and described by the error. */
  readonly error?: string | null | undefined;
  readonly containerClassName?: string | undefined;
}

export function TextField({
  id,
  label,
  hint,
  error,
  className,
  containerClassName,
  ...rest
}: TextFieldProps) {
  const ids = useFieldIds(id, hint, error);
  return (
    <div className={cx('space-y-1.5', containerClassName)}>
      <label htmlFor={ids.inputId} className={LABEL_CLASSES}>
        {label}
      </label>
      <input
        {...rest}
        id={ids.inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.describedBy}
        className={cx(INPUT_CLASSES, className)}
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
