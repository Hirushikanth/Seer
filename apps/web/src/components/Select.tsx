import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx, HINT_CLASSES, INPUT_CLASSES, LABEL_CLASSES, useFieldIds } from './field-utils';
import { FieldError } from './FieldError';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export interface SelectProps
  extends Omit<ComponentPropsWithRef<'select'>, 'id' | 'aria-invalid' | 'aria-describedby'> {
  readonly id?: string | undefined;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly error?: string | null | undefined;
  readonly options?: readonly SelectOption[] | undefined;
  /** Renders an empty first option with this label (value ""). */
  readonly placeholder?: string | undefined;
  readonly children?: ReactNode;
  readonly containerClassName?: string | undefined;
}

export function Select({
  id,
  label,
  hint,
  error,
  options,
  placeholder,
  children,
  className,
  containerClassName,
  ...rest
}: SelectProps) {
  const ids = useFieldIds(id, hint, error);
  return (
    <div className={cx('space-y-1.5', containerClassName)}>
      <label htmlFor={ids.inputId} className={LABEL_CLASSES}>
        {label}
      </label>
      <select
        {...rest}
        id={ids.inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.describedBy}
        className={cx(INPUT_CLASSES, 'pr-8', className)}
      >
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options?.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled === true}>
            {option.label}
          </option>
        ))}
        {children}
      </select>
      {hint !== undefined && hint !== '' ? (
        <p id={ids.hintId} className={HINT_CLASSES}>
          {hint}
        </p>
      ) : null}
      <FieldError id={ids.errorId} message={error} />
    </div>
  );
}
