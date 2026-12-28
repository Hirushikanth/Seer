import { useMemo, useState, type ComponentPropsWithRef } from 'react';
import { validateMoneyString, type MoneyMode } from '../lib/money';
import { TextField } from './TextField';

export interface MoneyInputProps
  extends Omit<
    ComponentPropsWithRef<'input'>,
    'id' | 'value' | 'defaultValue' | 'onChange' | 'type' | 'inputMode' | 'error' | 'aria-invalid' | 'aria-describedby'
  > {
  readonly id?: string | undefined;
  readonly label: string;
  /** Decimal string exactly as typed; never converted to a number. */
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Currency scale from GET /meta/currencies (0-4); JPY uses 0. */
  readonly decimalPlaces: number;
  /** Currency code used for messages, e.g. "LKR allows 2 decimal places." */
  readonly currency?: string | undefined;
  readonly mode?: MoneyMode | undefined;
  /** Server-side error; takes precedence over local validation. */
  readonly error?: string | null | undefined;
  readonly hint?: string | undefined;
  readonly containerClassName?: string | undefined;
}

function decimalPlacesLabel(decimalPlaces: number): string {
  return `${String(decimalPlaces)} decimal place${decimalPlaces === 1 ? '' : 's'}`;
}

// String-preserving money input. Value/onValueChange carry the raw decimal string; local
// validation mirrors the API money rules and is advisory (the API stays authoritative).
export function MoneyInput({
  id,
  label,
  value,
  onValueChange,
  decimalPlaces,
  currency,
  mode = 'POSITIVE',
  error,
  hint,
  onBlur,
  ...rest
}: MoneyInputProps) {
  const [touched, setTouched] = useState(false);
  const validation = useMemo(
    () =>
      validateMoneyString(value, {
        decimalPlaces,
        mode,
        ...(currency === undefined ? {} : { currency }),
      }),
    [value, decimalPlaces, mode, currency],
  );
  const showLocalError = !validation.ok && (touched || value !== '');
  const shownError = error ?? (showLocalError ? validation.message : null);
  const effectiveHint =
    hint ?? `${currency === undefined ? '' : `${currency} · `}${decimalPlacesLabel(decimalPlaces)}`;

  return (
    <TextField
      {...rest}
      id={id}
      label={label}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      placeholder={decimalPlaces === 0 ? '0' : `0.${'0'.repeat(decimalPlaces)}`}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
      onBlur={(event) => {
        setTouched(true);
        onBlur?.(event);
      }}
      hint={effectiveHint}
      error={shownError}
    />
  );
}
