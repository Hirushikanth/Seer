import { useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  Button,
  Dialog,
  MoneyInput,
  Select,
  TextField,
} from '../../components';
import {
  apiPatchIdempotent,
  apiPostIdempotent,
  isApiError,
  newIdempotencyKey,
} from '../../lib/api-client';
import { decimalPlacesFor } from '../../lib/meta';
import { validateMoneyString } from '../../lib/money';
import type { CurrencyItem } from '../../lib/types';
import type { Budget, Category } from '../../lib/ledger-types';
import {
  BUDGET_FIELD_PATHS,
  OVERALL_CATEGORY_LABEL,
  buildBudgetCreateBody,
  buildBudgetUpdateBody,
  collectBudgetFieldErrors,
  expenseCategoryOptions,
  isRetryableWithSameKey,
  monthInputFromValue,
  monthLabel,
  parseMonthInput,
} from './budget-payload';
import { MutationErrorAlert } from './MutationErrorAlert';

export interface BudgetFormDialogProps {
  readonly mode: 'create' | 'edit';
  readonly budget?: Budget | null | undefined;
  readonly categories: readonly Category[];
  readonly currencies: readonly CurrencyItem[];
  /** Selected list month (YYYY-MM-01) used as the create default. */
  readonly selectedMonth: string;
  readonly defaultCurrency: string;
  readonly onClose: () => void;
  readonly onSaved: (budget: Budget, mode: 'create' | 'edit') => void;
}

// Create/edit dialog for budgets. Create chooses category (overall = no category, or an active
// EXPENSE category), month, explicit currency (default reporting currency) and a positive
// limit. Edit changes only limit and/or currency; category and month are shown read-only and
// never sent. Archived-category budgets are read-only server-side; a 409 CATEGORY_ARCHIVED is
// surfaced inline. Client validation is advisory and mirrors the API contract.
export function BudgetFormDialog({
  mode,
  budget,
  categories,
  currencies,
  selectedMonth,
  defaultCurrency,
  onClose,
  onSaved,
}: BudgetFormDialogProps) {
  const editing = mode === 'edit' && budget != null ? budget : null;
  const categoryOptions = expenseCategoryOptions(categories);
  const categoryLookup = new Map(categories.map((category) => [category.id, category]));
  const defaultCurrencySupported = currencies.some((item) => item.code === defaultCurrency);
  const currencyDefault = defaultCurrencySupported
    ? defaultCurrency
    : (currencies[0]?.code ?? defaultCurrency);

  const [categoryId, setCategoryId] = useState('');
  const [monthInput, setMonthInput] = useState(() => monthInputFromValue(selectedMonth));
  const [currency, setCurrency] = useState(editing?.currency ?? currencyDefault);
  const [limit, setLimit] = useState(editing?.limit ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const keyRef = useRef<string | null>(null);
  const categoryRef = useRef<HTMLSelectElement>(null);
  const limitRef = useRef<HTMLInputElement>(null);

  const editingCategory = editing?.categoryId != null ? categoryLookup.get(editing.categoryId) : undefined;
  const editingCategoryLabel =
    editing === null
      ? ''
      : editing.categoryId === null
        ? OVERALL_CATEGORY_LABEL
        : (editingCategory?.name ?? 'Unknown category');

  const decimals = decimalPlacesFor(currency, currencies);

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

  const pendingUpdate =
    editing === null ? null : buildBudgetUpdateBody(editing, { limit, currency });
  const unchanged = pendingUpdate !== null && Object.keys(pendingUpdate).length === 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const nextErrors: Record<string, string> = {};

    if (editing === null) {
      const monthResult = parseMonthInput(monthInput);
      if (!monthResult.ok) nextErrors['month'] = monthResult.message;

      const activeExpense = categories.some(
        (category) =>
          category.id === categoryId &&
          category.archivedAt === null &&
          category.kind === 'EXPENSE',
      );
      if (categoryId !== '' && !activeExpense) {
        nextErrors['category'] = 'Choose an active expense category.';
      }
    }

    if (decimals === null) {
      nextErrors['currency'] = 'Choose a supported currency.';
    } else {
      const limitCheck = validateMoneyString(limit, {
        decimalPlaces: decimals,
        mode: 'POSITIVE',
        currency,
      });
      if (!limitCheck.ok) nextErrors['limit'] = limitCheck.message;
    }

    if (unchanged) {
      nextErrors['limit'] = 'Change the limit or currency to save.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});

    setSubmitting(true);
    const key = keyRef.current ?? newIdempotencyKey();
    keyRef.current = key;
    try {
      let saved: Budget;
      if (editing === null) {
        const body = buildBudgetCreateBody({
          monthInput: monthInput,
          categoryId,
          limit,
          currency,
        });
        const result = await apiPostIdempotent<Budget>('/budgets', body, {
          idempotencyKey: key,
        });
        saved = result.data;
      } else {
        const body = buildBudgetUpdateBody(editing, { limit, currency });
        const result = await apiPatchIdempotent<Budget>(`/budgets/${editing.id}`, body, {
          idempotencyKey: key,
        });
        saved = result.data;
      }
      keyRef.current = null;
      onSaved(saved, mode);
    } catch (caught) {
      if (!isRetryableWithSameKey(caught)) keyRef.current = null;
      if (isApiError(caught) && caught.fields.length > 0) {
        const collected = collectBudgetFieldErrors(caught, BUDGET_FIELD_PATHS);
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

  const title = mode === 'create' ? 'Add budget' : 'Edit budget';
  const descriptionText =
    editing === null
      ? 'Set a monthly limit in its own currency for all spending or for one expense category.'
      : 'Change the limit or currency for this budget.';

  return (
    <Dialog
      open
      onClose={handleClose}
      title={title}
      description={descriptionText}
      initialFocusRef={editing === null ? categoryRef : limitRef}
      size="lg"
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {formError !== null ? (
          <MutationErrorAlert error={formError} context={editing === null ? 'create' : 'edit'} />
        ) : null}

        {editing !== null ? (
          <Alert variant="info">
            Category: {editingCategoryLabel} · Month: {monthLabel(editing.month)}. Category and
            month can’t be changed after creation.
          </Alert>
        ) : null}

        {editing === null ? (
          <Select
            ref={categoryRef}
            label="Category"
            name="category"
            value={categoryId}
            onChange={(event) => {
              setCategoryId(event.target.value);
              clearFieldError('category');
            }}
            options={categoryOptions}
            error={errors['category'] ?? null}
            hint="Overall budgets cover all expense categories. Per-category budgets cover the category and its subcategories."
          />
        ) : null}

        {editing === null ? (
          <TextField
            label="Month"
            name="month"
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            placeholder="YYYY-MM"
            value={monthInput}
            onChange={(event) => {
              setMonthInput(event.target.value);
              clearFieldError('month');
            }}
            hint="YYYY-MM (stored as the first day of the month)."
            error={errors['month'] ?? null}
            containerClassName="max-w-xs"
          />
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Currency"
            name="currency"
            value={currency}
            onChange={(event) => {
              setCurrency(event.target.value);
              clearFieldError('currency');
            }}
            options={currencies.map((item) => ({
              value: item.code,
              label: `${item.code} (${String(item.decimalPlaces)} decimal place${
                item.decimalPlaces === 1 ? '' : 's'
              })`,
            }))}
            hint="The budget stores its own currency; changing the reporting currency never changes it."
            error={errors['currency'] ?? null}
          />
          <MoneyInput
            ref={limitRef}
            label="Limit"
            name="limit"
            value={limit}
            onValueChange={(value) => {
              setLimit(value);
              clearFieldError('limit');
            }}
            decimalPlaces={decimals ?? 2}
            currency={currency}
            mode="POSITIVE"
            error={errors['limit'] ?? null}
            hint={`Monthly limit in ${currency}.`}
          />
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting} disabled={unchanged}>
            {submitting
              ? editing === null
                ? 'Creating budget…'
                : 'Saving changes…'
              : editing === null
                ? 'Create budget'
                : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
