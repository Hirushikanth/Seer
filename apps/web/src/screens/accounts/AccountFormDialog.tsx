import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Button,
  DateInput,
  Dialog,
  ErrorState,
  LoadingState,
  MoneyInput,
  Select,
  TextField,
} from '../../components';
import {
  apiPatch,
  apiPostIdempotent,
  isApiError,
  newIdempotencyKey,
} from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import { decimalPlacesFor } from '../../lib/meta';
import { validateMoneyString } from '../../lib/money';
import { validateDateString } from '../../lib/validation';
import { collectFieldErrors, isRetryableWithSameKey } from './account-errors';
import {
  ACCOUNT_TYPES,
  ACCOUNT_TYPE_LABELS,
  DUE_DAY_OPTIONS,
  OPENING_BALANCE_MIN_DATE,
  codePointLength,
  isNegativeMoney,
  isZeroMoney,
} from './account-display';
import {
  buildAccountCreateBody,
  buildAccountUpdateBody,
  type AccountFormValues,
} from './account-payloads';
import type { CurrenciesQuery } from './queries';
import type { Account, AccountType, OpeningBalanceInput } from './types';
import { MutationErrorAlert } from './MutationErrorAlert';

export interface AccountFormDialogProps {
  readonly mode: 'create' | 'edit';
  readonly account?: Account | null | undefined;
  readonly currencies: CurrenciesQuery;
  readonly timeZone: string;
  readonly defaultCurrency: string;
  readonly onClose: () => void;
  readonly onSaved: (account: Account, mode: 'create' | 'edit') => void;
}

const DESCRIPTION_SAFETY_HINT =
  'Optional, up to 500 characters. Don’t put passwords, recovery codes, card PINs, full card numbers, or private documents here — Seer stores descriptions as plain text.';

function fieldPathMap(mode: 'create' | 'edit', type: AccountType): Record<string, string> {
  const paths: Record<string, string> = { name: 'name', description: 'description' };
  if (mode === 'create') {
    paths['type'] = 'type';
    paths['currency'] = 'currency';
  }
  if (type === 'BANK') paths['withdrawalFee'] = 'withdrawalFee';
  if (type === 'CARD') {
    paths['creditLimit'] = 'creditLimit';
    paths['dueDay'] = 'dueDay';
    if (mode === 'create') {
      paths['openingBalance.date'] = 'openingDate';
      paths['openingBalance.amountOwed'] = 'openingAmount';
    }
  } else if (mode === 'create') {
    paths['openingBalance.date'] = 'openingDate';
    paths['openingBalance.amount'] = 'openingAmount';
  }
  return paths;
}

// Create/edit dialog for accounts. In edit mode type and currency are fixed after creation:
// they are shown as read-only text (never as inputs) and omitted from the PATCH payload.
// Client validation is advisory and mirrors the API contract; server field errors map back to
// the inputs, and 409/429/other failures render in a form-level Alert.
export function AccountFormDialog({
  mode,
  account,
  currencies,
  timeZone,
  defaultCurrency,
  onClose,
  onSaved,
}: AccountFormDialogProps) {
  const editing = mode === 'edit' && account != null ? account : null;
  const [name, setName] = useState(editing?.name ?? '');
  const [type, setType] = useState<AccountType>(editing?.type ?? 'CASH');
  const [currency, setCurrency] = useState<string>(editing?.currency ?? defaultCurrency);
  const [description, setDescription] = useState(editing?.description ?? '');
  const [withdrawalFee, setWithdrawalFee] = useState(
    editing !== null && editing.type === 'BANK' ? (editing.withdrawalFee ?? '0') : '',
  );
  const [creditLimit, setCreditLimit] = useState(
    editing !== null && editing.type === 'CARD' ? (editing.card?.creditLimit ?? '') : '',
  );
  const [dueDay, setDueDay] = useState(
    editing !== null && editing.type === 'CARD' && editing.card?.dueDay != null
      ? String(editing.card.dueDay)
      : '',
  );
  const [openingAmount, setOpeningAmount] = useState('');
  const [openingDate, setOpeningDate] = useState(() => todayIsoDate(timeZone));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const keyRef = useRef<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusedRef = useRef(false);

  const formReady = currencies.data !== undefined;

  useEffect(() => {
    if (!formReady || focusedRef.current || nameRef.current === null) return;
    focusedRef.current = true;
    nameRef.current.focus();
  }, [formReady]);

  const today = todayIsoDate(timeZone);
  const items = currencies.data?.items ?? [];
  const decimals = currencies.data === undefined ? null : decimalPlacesFor(currency, items);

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

  function handleTypeChange(next: AccountType): void {
    keyRef.current = null;
    setFormError(null);
    setType(next);
    setErrors({});
    setWithdrawalFee('');
    setCreditLimit('');
    setDueDay('');
    setOpeningAmount('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting || currencies.data === undefined || decimals === null) return;
    setFormError(null);

    const nextErrors: Record<string, string> = {};
    const nameLength = codePointLength(name);
    if (nameLength < 1) nextErrors['name'] = 'This field is required.';
    else if (nameLength > 100) nextErrors['name'] = 'Must be 1–100 characters.';

    if (codePointLength(description) > 500) {
      nextErrors['description'] = 'Must be at most 500 characters.';
    }

    if (type === 'BANK' && (editing !== null || withdrawalFee !== '')) {
      const feeCheck = validateMoneyString(withdrawalFee, {
        decimalPlaces: decimals,
        mode: 'NON_NEGATIVE',
        currency,
      });
      if (!feeCheck.ok) nextErrors['withdrawalFee'] = feeCheck.message;
    }

    if (type === 'CARD' && creditLimit !== '') {
      const limitCheck = validateMoneyString(creditLimit, {
        decimalPlaces: decimals,
        mode: 'POSITIVE',
        currency,
      });
      if (!limitCheck.ok) nextErrors['creditLimit'] = limitCheck.message;
    }

    let openingBalance: OpeningBalanceInput | undefined;
    if (editing === null && openingAmount !== '') {
      const isCard = type === 'CARD';
      const amountCheck = validateMoneyString(openingAmount, {
        decimalPlaces: decimals,
        mode: isCard ? 'POSITIVE' : 'SIGNED',
        currency,
      });
      if (!amountCheck.ok) {
        nextErrors['openingAmount'] = amountCheck.message;
      } else if (!isCard && isZeroMoney(openingAmount)) {
        // Zero creates no opening transaction on create, so the field is omitted entirely.
      } else {
        const dateCheck = validateDateString(openingDate, {
          minDate: OPENING_BALANCE_MIN_DATE,
          maxDate: today,
        });
        if (!dateCheck.ok) {
          nextErrors['openingDate'] = dateCheck.message;
        } else {
          openingBalance = isCard
            ? { date: openingDate, amountOwed: openingAmount }
            : { date: openingDate, amount: openingAmount };
        }
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});

    const values: AccountFormValues = {
      name,
      type,
      currency,
      description,
      withdrawalFee,
      creditLimit,
      dueDay,
      openingAmount,
      openingDate,
    };

    setSubmitting(true);
    const key = keyRef.current ?? newIdempotencyKey();
    keyRef.current = key;
    try {
      let saved: Account;
      if (editing === null) {
        const body = buildAccountCreateBody(values, openingBalance);
        const result = await apiPostIdempotent<Account>('/accounts', body, {
          idempotencyKey: key,
        });
        saved = result.data;
      } else {
        const body = buildAccountUpdateBody(editing, values);
        // PATCH /accounts/{id} requires an Idempotency-Key; the shared client exposes
        // apiPatch but no apiPatchIdempotent helper, so the header is passed explicitly.
        saved = await apiPatch<Account>(`/accounts/${editing.id}`, body, {
          headers: { 'Idempotency-Key': key },
        });
      }
      keyRef.current = null;
      onSaved(saved, mode);
    } catch (caught) {
      if (!isRetryableWithSameKey(caught)) keyRef.current = null;
      if (isApiError(caught) && caught.code === 'VALIDATION_FAILED') {
        const collected = collectFieldErrors(caught, fieldPathMap(mode, type));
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

  const title = mode === 'create' ? 'Add account' : 'Edit account';
  const descriptionText =
    editing === null
      ? 'Track a new cash, bank, e-wallet or card account.'
      : `Update the details for ${editing.name}.`;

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
  } else if (items.length === 0 || decimals === null) {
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
        {formError !== null ? (
          <MutationErrorAlert error={formError} context={mode === 'create' ? 'create' : 'edit'} />
        ) : null}

        {editing !== null ? (
          <Alert variant="info">
            Type and currency can’t be changed after creation: {ACCOUNT_TYPE_LABELS[editing.type]} ·{' '}
            {editing.currency}.
          </Alert>
        ) : null}

        <TextField
          ref={nameRef}
          label="Name"
          name="name"
          autoComplete="off"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            clearFieldError('name');
          }}
          hint="1–100 characters."
          error={errors['name'] ?? null}
          containerClassName="max-w-lg"
        />

        {editing === null ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Type"
              name="type"
              value={type}
              onChange={(event) => {
                handleTypeChange(event.target.value as AccountType);
              }}
              options={ACCOUNT_TYPES.map((item) => ({
                value: item,
                label: ACCOUNT_TYPE_LABELS[item],
              }))}
              error={errors['type'] ?? null}
              hint={
                type === 'CARD'
                  ? 'Cards track amount owed, an optional credit limit and due day.'
                  : type === 'BANK'
                    ? 'Bank accounts can carry a cash-withdrawal fee.'
                    : undefined
              }
            />
            <Select
              label="Currency"
              name="currency"
              value={currency}
              onChange={(event) => {
                setCurrency(event.target.value);
                clearFieldError('currency');
              }}
              options={items.map((item) => ({
                value: item.code,
                label: `${item.code} (${String(item.decimalPlaces)} decimal place${
                  item.decimalPlaces === 1 ? '' : 's'
                })`,
              }))}
              hint="Type and currency can’t be changed after creation."
              error={errors['currency'] ?? null}
            />
          </div>
        ) : null}

        <TextField
          label="Description (optional)"
          name="description"
          autoComplete="off"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
            clearFieldError('description');
          }}
          hint={DESCRIPTION_SAFETY_HINT}
          error={errors['description'] ?? null}
        />

        {type === 'BANK' ? (
          <MoneyInput
            label="Withdrawal fee (optional)"
            name="withdrawalFee"
            value={withdrawalFee}
            onValueChange={(value) => {
              setWithdrawalFee(value);
              clearFieldError('withdrawalFee');
            }}
            decimalPlaces={decimals}
            currency={currency}
            mode="NON_NEGATIVE"
            error={errors['withdrawalFee'] ?? null}
            hint="Charged when you withdraw cash from this bank account. Leave blank to default to 0 (edit prefills the current fee)."
            containerClassName="max-w-lg"
          />
        ) : null}

        {type === 'CARD' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <MoneyInput
              label="Credit limit (optional)"
              name="creditLimit"
              value={creditLimit}
              onValueChange={(value) => {
                setCreditLimit(value);
                clearFieldError('creditLimit');
              }}
              decimalPlaces={decimals}
              currency={currency}
              mode="POSITIVE"
              error={errors['creditLimit'] ?? null}
              hint="Available credit is shown only when a limit is set."
            />
            <Select
              label="Due day (optional)"
              name="dueDay"
              value={dueDay}
              onChange={(event) => {
                setDueDay(event.target.value);
                clearFieldError('dueDay');
              }}
              placeholder="No due day"
              options={DUE_DAY_OPTIONS}
              error={errors['dueDay'] ?? null}
              hint="Day of the month the payment is due (1–31); shorter months use the last day."
            />
          </div>
        ) : null}

        {editing === null ? (
          <fieldset className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
            <legend className="px-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
              Opening balance (optional)
            </legend>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {type === 'CARD'
                ? 'Enter what you already owe on the card. Leave blank for no opening transaction.'
                : 'Enter the starting balance for this account. Leave blank or enter 0 to create no opening transaction.'}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <DateInput
                label="Opening balance date"
                name="openingDate"
                value={openingDate}
                onValueChange={(value) => {
                  setOpeningDate(value);
                  clearFieldError('openingDate');
                }}
                minDate={OPENING_BALANCE_MIN_DATE}
                maxDate={today}
                error={errors['openingDate'] ?? null}
                hint={`Between ${OPENING_BALANCE_MIN_DATE} and ${today}.`}
              />
              <MoneyInput
                label={type === 'CARD' ? 'Amount owed' : 'Opening balance amount'}
                name="openingAmount"
                value={openingAmount}
                onValueChange={(value) => {
                  setOpeningAmount(value);
                  clearFieldError('openingAmount');
                }}
                decimalPlaces={decimals}
                currency={currency}
                mode={type === 'CARD' ? 'POSITIVE' : 'SIGNED'}
                error={errors['openingAmount'] ?? null}
                hint={
                  type === 'CARD'
                    ? 'Enter a positive amount owed; it is stored as a negative ledger balance.'
                    : 'Negative amounts are allowed and will show a negative balance warning.'
                }
              />
            </div>
            {type !== 'CARD' && isNegativeMoney(openingAmount) ? (
              <Alert variant="warning" title="Negative opening balance">
                <p>This account will show a negative balance warning.</p>
              </Alert>
            ) : null}
            {type !== 'CARD' && openingAmount !== '' && isZeroMoney(openingAmount) ? (
              <p className="text-sm text-slate-600 dark:text-slate-400" role="status">
                Zero amount: no opening transaction will be created.
              </p>
            ) : null}
          </fieldset>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            {submitting
              ? mode === 'create'
                ? 'Creating account…'
                : 'Saving changes…'
              : mode === 'create'
                ? 'Create account'
                : 'Save changes'}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <Dialog
      open
      onClose={handleClose}
      title={title}
      description={descriptionText}
      initialFocusRef={nameRef}
      size="lg"
    >
      {body}
    </Dialog>
  );
}
