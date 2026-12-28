import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, DateInput, Dialog, Select, TextField } from '../../components';
import {
  apiPostIdempotent,
  isApiError,
  newIdempotencyKey,
} from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import { validateDateString } from '../../lib/validation';
import type { CurrencyItem } from '../../lib/types';
import type { Rate } from '../../lib/ledger-types';
import {
  RATE_MIN_DATE,
  SAME_CURRENCY_MESSAGE,
  buildRateCreateBody,
  collectRateFieldErrors,
  isRetryableWithSameKey,
  rateMaxDate,
  validateRateString,
} from './rate-payload';
import { MutationErrorAlert } from './MutationErrorAlert';

export interface RateFormDialogProps {
  readonly currencies: readonly CurrencyItem[];
  readonly defaultBase: string;
  readonly onClose: () => void;
  readonly onSaved: (rate: Rate) => void;
}

function currencyOptionLabel(item: CurrencyItem): string {
  return `${item.code} (${String(item.decimalPlaces)} decimal place${
    item.decimalPlaces === 1 ? '' : 's'
  })`;
}

// Add manual rate dialog: base/quote (from the supported currencies, base <> quote), a positive
// rate with at most 10 decimal places, and a rate date within 2000-01-01..server-UTC today+1.
// The rate field uses TextField rather than MoneyInput because MoneyInput's validation is
// capped at currency scale (0-4 decimals) while rates allow 10. Adds and deletes share the
// 60-per-hour API limit; 429s render Retry-After copy via describeRateLimit.
export function RateFormDialog({ currencies, defaultBase, onClose, onSaved }: RateFormDialogProps) {
  const initialBase = currencies.some((item) => item.code === defaultBase)
    ? defaultBase
    : (currencies[0]?.code ?? '');
  const initialQuote =
    currencies.find((item) => item.code !== initialBase)?.code ?? currencies[0]?.code ?? '';

  const [base, setBase] = useState(initialBase);
  const [quote, setQuote] = useState(initialQuote);
  const [rate, setRate] = useState('');
  const [date, setDate] = useState(() => todayIsoDate('UTC'));
  const [rateTouched, setRateTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const keyRef = useRef<string | null>(null);
  const baseRef = useRef<HTMLSelectElement>(null);

  const maxDate = rateMaxDate();
  const currencyOptions = currencies.map((item) => ({
    value: item.code,
    label: currencyOptionLabel(item),
  }));

  const rateLocal = useMemo(() => validateRateString(rate), [rate]);
  const showLocalRateError = !rateLocal.ok && (rateTouched || rate !== '');
  const shownRateError = errors['rate'] ?? (showLocalRateError ? rateLocal.message : null);
  const sameCurrency = base !== '' && quote !== '' && base === quote;
  const shownQuoteError = errors['quote'] ?? (sameCurrency ? SAME_CURRENCY_MESSAGE : null);

  function markEdited(): void {
    keyRef.current = null;
    setFormError(null);
  }

  function clearFieldError(key: string): void {
    markEdited();
    setErrors((previous) => {
      if (previous[key] === undefined) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }

  function handleClose(): void {
    if (submitting) return;
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const nextErrors: Record<string, string> = {};
    if (base === '') nextErrors['base'] = 'This field is required.';
    if (quote === '') nextErrors['quote'] = 'This field is required.';
    else if (base !== '' && base === quote) nextErrors['quote'] = SAME_CURRENCY_MESSAGE;
    if (!rateLocal.ok) nextErrors['rate'] = rateLocal.message;
    const dateCheck = validateDateString(date, { minDate: RATE_MIN_DATE, maxDate });
    if (!dateCheck.ok) nextErrors['date'] = dateCheck.message;

    if (Object.keys(nextErrors).length > 0) {
      setRateTouched(true);
      setErrors(nextErrors);
      return;
    }
    setErrors({});

    const body = buildRateCreateBody({ base, quote, date, rate });
    setSubmitting(true);
    const key = keyRef.current ?? newIdempotencyKey();
    keyRef.current = key;
    try {
      const result = await apiPostIdempotent<Rate>('/rates/manual', body, {
        idempotencyKey: key,
      });
      keyRef.current = null;
      onSaved(result.data);
    } catch (caught) {
      if (!isRetryableWithSameKey(caught)) keyRef.current = null;
      if (isApiError(caught) && caught.fields.length > 0) {
        const collected = collectRateFieldErrors(caught);
        const mappedKeys = Object.keys(collected.mapped);
        if (mappedKeys.length > 0) {
          setErrors(collected.mapped);
          if (collected.hasUnmapped) setFormError(caught);
        } else {
          setFormError(caught);
        }
      } else {
        setFormError(caught);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open
      onClose={handleClose}
      title="Add manual rate"
      description="Enter your own exchange rate for a currency pair and date. It is private to your account."
      initialFocusRef={baseRef}
      size="lg"
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {formError !== null ? <MutationErrorAlert error={formError} context="create" /> : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            ref={baseRef}
            label="Base currency"
            name="base"
            value={base}
            onChange={(event) => {
              setBase(event.target.value);
              clearFieldError('base');
              clearFieldError('quote');
            }}
            options={currencyOptions}
            error={errors['base'] ?? null}
            hint="The currency you are converting from."
          />
          <Select
            label="Quote currency"
            name="quote"
            value={quote}
            onChange={(event) => {
              setQuote(event.target.value);
              clearFieldError('quote');
            }}
            options={currencyOptions}
            error={shownQuoteError}
            hint="The currency you are converting to. It must differ from the base."
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Rate"
            name="rate"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={rate}
            onChange={(event) => {
              setRate(event.target.value);
              clearFieldError('rate');
            }}
            onBlur={() => {
              setRateTouched(true);
            }}
            hint="Positive, up to 10 decimal places."
            error={shownRateError}
          />
          <DateInput
            label="Rate date"
            name="date"
            value={date}
            onValueChange={(value) => {
              setDate(value);
              clearFieldError('date');
            }}
            minDate={RATE_MIN_DATE}
            maxDate={maxDate}
            hint={`Between ${RATE_MIN_DATE} and ${maxDate} (server UTC, up to tomorrow).`}
            error={errors['date'] ?? null}
          />
        </div>

        <Alert variant="info">
          <p>
            Adding and deleting manual rates share a limit of 60 changes per hour. Manual rates
            are private estimates and never change posted amounts.
          </p>
        </Alert>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            {submitting ? 'Adding rate…' : 'Add rate'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
