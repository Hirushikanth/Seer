import { useMemo, useState, type ComponentPropsWithRef } from 'react';
import { validateDateString } from '../lib/validation';
import { TextField } from './TextField';

export interface DateInputProps
  extends Omit<
    ComponentPropsWithRef<'input'>,
    'id' | 'value' | 'defaultValue' | 'onChange' | 'type' | 'error' | 'aria-invalid' | 'aria-describedby'
  > {
  readonly id?: string | undefined;
  readonly label: string;
  /** YYYY-MM-DD string exactly as typed. */
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Inclusive bounds as YYYY-MM-DD strings (e.g. "2000-01-01" and local today). */
  readonly minDate?: string | undefined;
  readonly maxDate?: string | undefined;
  /** Server-side error; takes precedence over local validation. */
  readonly error?: string | null | undefined;
  readonly hint?: string | undefined;
  readonly containerClassName?: string | undefined;
}

// Text input for YYYY-MM-DD calendar dates with strict validation (format + real calendar
// date + optional bounds). A native <input type="date"> was rejected because its presentation
// and keyboard behaviour are locale-dependent; YYYY-MM-DD typing is deterministic and works
// with the API's date format directly.
export function DateInput({
  id,
  label,
  value,
  onValueChange,
  minDate,
  maxDate,
  error,
  hint = 'YYYY-MM-DD',
  onBlur,
  ...rest
}: DateInputProps) {
  const [touched, setTouched] = useState(false);
  const validation = useMemo(
    () =>
      validateDateString(value, {
        ...(minDate === undefined ? {} : { minDate }),
        ...(maxDate === undefined ? {} : { maxDate }),
      }),
    [value, minDate, maxDate],
  );
  const showLocalError = !validation.ok && (touched || value !== '');
  const shownError = error ?? (showLocalError ? validation.message : null);

  return (
    <TextField
      {...rest}
      id={id}
      label={label}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={10}
      placeholder="YYYY-MM-DD"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
      onBlur={(event) => {
        setTouched(true);
        onBlur?.(event);
      }}
      hint={hint}
      error={shownError}
    />
  );
}
