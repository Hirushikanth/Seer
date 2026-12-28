import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Button,
  DateInput,
  Dialog,
  ErrorState,
  LoadingState,
  MoneyInput,
} from '../../components';
import { apiPutIdempotent, isApiError, newIdempotencyKey } from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import { decimalPlacesFor } from '../../lib/meta';
import { validateMoneyString } from '../../lib/money';
import { validateDateString } from '../../lib/validation';
import { collectFieldErrors, isRetryableWithSameKey } from './account-errors';
import { OPENING_BALANCE_MIN_DATE, isNegativeMoney, isZeroMoney } from './account-display';
import { buildOpeningBalanceBody } from './account-payloads';
import { MutationErrorAlert } from './MutationErrorAlert';
import type { CurrenciesQuery } from './queries';
import type { Account } from '../../lib/ledger-types';

export interface OpeningBalanceDialogProps {
  readonly account: Account;
  readonly currencies: CurrenciesQuery;
  readonly timeZone: string;
  readonly onClose: () => void;
  readonly onSaved: (account: Account) => void;
}

// PUT /accounts/{id}/opening-balance dialog. Saving a non-zero amount sets an opening balance
// or corrects the existing one through the API's correction flow (reverse old + post new
// atomically). Non-card accounts send a signed `amount` (zero creates nothing and removes an
// existing one); cards send a positive `amountOwed`. Removal (openingBalance: null) is a
// separate confirmed action from the detail panel.
export function OpeningBalanceDialog({
  account,
  currencies,
  timeZone,
  onClose,
  onSaved,
}: OpeningBalanceDialogProps) {
  const isCard = account.type === 'CARD';
  const [date, setDate] = useState(() => todayIsoDate(timeZone));
  const [amount, setAmount] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const keyRef = useRef<string | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const focusedRef = useRef(false);

  const items = currencies.data?.items ?? [];
  const decimals = decimalPlacesFor(account.currency, items);
  const formReady = currencies.data !== undefined && decimals !== null;
  const today = todayIsoDate(timeZone);

  useEffect(() => {
    if (!formReady || focusedRef.current || amountRef.current === null) return;
    focusedRef.current = true;
    amountRef.current.focus();
  }, [formReady]);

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
    if (submitting || decimals === null) return;
    setFormError(null);

    const nextErrors: Record<string, string> = {};
    const amountCheck = validateMoneyString(amount, {
      decimalPlaces: decimals,
      mode: isCard ? 'POSITIVE' : 'SIGNED',
      currency: account.currency,
    });
    if (amount === '') nextErrors['amount'] = 'This field is required.';
    else if (!amountCheck.ok) nextErrors['amount'] = amountCheck.message;

    const dateCheck = validateDateString(date, {
      minDate: OPENING_BALANCE_MIN_DATE,
      maxDate: today,
    });
    if (!dateCheck.ok) nextErrors['date'] = dateCheck.message;

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});

    const body = buildOpeningBalanceBody(account.type, date, amount);
    setSubmitting(true);
    const key = keyRef.current ?? newIdempotencyKey();
    keyRef.current = key;
    try {
      const result = await apiPutIdempotent<Account>(
        `/accounts/${account.id}/opening-balance`,
        body,
        { idempotencyKey: key },
      );
      keyRef.current = null;
      onSaved(result.data);
    } catch (caught) {
      if (!isRetryableWithSameKey(caught)) keyRef.current = null;
      if (isApiError(caught) && caught.code === 'VALIDATION_FAILED') {
        const paths: Record<string, string> = {
          'openingBalance.date': 'date',
          [isCard ? 'openingBalance.amountOwed' : 'openingBalance.amount']: 'amount',
        };
        const collected = collectFieldErrors(caught, paths);
        if (Object.keys(collected.mapped).length > 0) {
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

  let body: ReactNode;
  if (currencies.isPending) {
    body = <LoadingState label="Loading currencies…" />;
  } else if (currencies.isError) {
    body = (
      <ErrorState
        error={currencies.error}
        title="Could not load currencies"
        onRetry={() => {
          void currencies.refetch();
        }}
      />
    );
  } else if (decimals === null) {
    body = (
      <ErrorState
        error={new Error('Currency details are unavailable. Try again.')}
        title="Could not load currencies"
        onRetry={() => {
          void currencies.refetch();
        }}
      />
    );
  } else {
    body = (
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        <Alert variant="info" title="How opening balances work">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              Saving an amount sets an opening balance. If one already exists, Seer corrects it:
              the old opening balance is reversed and the new one is posted together in one
              atomic step, so the account keeps a single opening balance.
            </li>
            {isCard ? (
              <>
                <li>
                  Enter a positive amount owed; it is stored as a negative ledger balance. Saving
                  0 is not allowed for cards.
                </li>
                <li>To remove the opening balance, use Remove opening balance on the account details.</li>
              </>
            ) : (
              <>
                <li>
                  Entering 0 creates no opening balance. If one already exists, saving 0 removes
                  it and leaves none.
                </li>
                <li>Negative amounts are allowed; the account will show a negative balance warning.</li>
              </>
            )}
          </ul>
        </Alert>

        {formError !== null ? (
          <MutationErrorAlert error={formError} context="openingBalance" />
        ) : null}

        <DateInput
          label="Opening balance date"
          name="openingDate"
          value={date}
          onValueChange={(value) => {
            setDate(value);
            clearFieldError('date');
          }}
          minDate={OPENING_BALANCE_MIN_DATE}
          maxDate={today}
          error={errors['date'] ?? null}
          hint={`Between ${OPENING_BALANCE_MIN_DATE} and ${today}.`}
          containerClassName="max-w-xs"
        />

        <MoneyInput
          ref={amountRef}
          label={isCard ? 'Amount owed' : 'Opening balance amount'}
          name="openingAmount"
          value={amount}
          onValueChange={(value) => {
            setAmount(value);
            clearFieldError('amount');
          }}
          decimalPlaces={decimals}
          currency={account.currency}
          mode={isCard ? 'POSITIVE' : 'SIGNED'}
          error={errors['amount'] ?? null}
          hint={
            isCard
              ? 'Positive amount you owe. Stored as a negative ledger balance.'
              : 'Negative amounts are allowed and will show a negative balance warning.'
          }
          containerClassName="max-w-sm"
        />

        {!isCard && isNegativeMoney(amount) ? (
          <Alert variant="warning" title="Negative opening balance">
            <p>This account will show a negative balance warning.</p>
          </Alert>
        ) : null}
        {!isCard && amount !== '' && isZeroMoney(amount) ? (
          <p className="text-sm text-slate-600 dark:text-slate-400" role="status">
            Zero amount: saving creates no opening balance (an existing one is removed).
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            {submitting ? 'Saving opening balance…' : 'Save opening balance'}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <Dialog
      open
      onClose={handleClose}
      title={`Opening balance for ${account.name}`}
      description="Set or correct the opening balance. Saving replaces any existing opening balance."
      initialFocusRef={amountRef}
      size="md"
    >
      {body}
    </Dialog>
  );
}
