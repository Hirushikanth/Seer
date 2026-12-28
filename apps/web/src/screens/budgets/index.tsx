import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  TextField,
} from '../../components';
import { apiDeleteIdempotent, newIdempotencyKey } from '../../lib/api-client';
import { useCurrencies } from '../../lib/meta';
import { useLocation, useNavigate } from '../../lib/router';
import { useSession } from '../../lib/session-context';
import type { NumberFormat } from '../../lib/types';
import type { Budget, Category } from '../../lib/ledger-types';
import {
  BUDGETS_QUERY_KEY,
  useBudgetCategories,
  useBudgets,
} from './budgets-api';
import { BudgetCard } from './BudgetCard';
import { BudgetFormDialog } from './BudgetFormDialog';
import { ConfirmDialog } from './ConfirmDialog';
import {
  budgetCategoryLabel,
  currentBudgetMonth,
  formatBudgetMoney,
  isBudgetMonthValue,
  isRetryableWithSameKey,
  monthInputFromValue,
  monthLabel,
  parseMonthInput,
} from './budget-payload';

type DialogState =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly budget: Budget }
  | { readonly kind: 'delete'; readonly budget: Budget }
  | null;

const DEFAULT_NUMBER_FORMAT: NumberFormat = '1,234.56';

// Budgets screen (#/budgets): monthly overall and per-category budgets with progress for a
// selected month. #/budgets?month=YYYY-MM-01 selects the month (defaults to the current month
// in the user's time zone); changing the selector updates that query parameter.
export default function BudgetsScreen() {
  const { user } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currenciesQuery = useCurrencies();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const actionKeyRef = useRef<string | null>(null);

  const numberFormat = user?.preferences.numberFormat ?? DEFAULT_NUMBER_FORMAT;
  const timeZone = user?.timeZone ?? 'UTC';
  const defaultCurrency = user?.reportingCurrency ?? 'LKR';
  const currencyItems = currenciesQuery.data?.items ?? [];

  const requestedMonth = location.query.get('month');
  const selectedMonth =
    requestedMonth !== null && isBudgetMonthValue(requestedMonth)
      ? requestedMonth
      : currentBudgetMonth(timeZone);

  const budgetsQuery = useBudgets(selectedMonth);
  const categoriesQuery = useBudgetCategories();

  const [monthDraft, setMonthDraft] = useState<{
    readonly forMonth: string;
    readonly value: string;
    readonly error: string | null;
  }>(() => ({ forMonth: selectedMonth, value: monthInputFromValue(selectedMonth), error: null }));
  const monthInput =
    monthDraft.forMonth === selectedMonth ? monthDraft.value : monthInputFromValue(selectedMonth);
  const monthError = monthDraft.forMonth === selectedMonth ? monthDraft.error : null;

  const categories = useMemo(() => categoriesQuery.data?.items ?? [], [categoriesQuery.data]);
  const categoriesById = useMemo(
    () => new Map<string, Category>(categories.map((category) => [category.id, category])),
    [categories],
  );

  const createOpen = dialog?.kind === 'create';
  const editTarget = dialog?.kind === 'edit' ? dialog.budget : null;
  const deleteTarget = dialog?.kind === 'delete' ? dialog.budget : null;
  const budgetMonth = selectedMonth;

  function openDialog(next: Exclude<DialogState, null>): void {
    actionKeyRef.current = null;
    setNotice(null);
    setDialog(next);
  }

  function closeDialog(): void {
    setDialog(null);
  }

  function invalidateBudgets(): void {
    void queryClient.invalidateQueries({ queryKey: BUDGETS_QUERY_KEY });
  }

  function handleSaved(saved: Budget, mode: 'create' | 'edit'): void {
    const label = budgetCategoryLabel(saved, categoriesById);
    setDialog(null);
    setNotice(mode === 'create' ? `Budget created: ${label}.` : `Budget updated: ${label}.`);
    invalidateBudgets();
  }

  function confirmKey(): string {
    const key = actionKeyRef.current ?? newIdempotencyKey();
    actionKeyRef.current = key;
    return key;
  }

  function releaseKeyOnFailure(error: unknown): void {
    if (!isRetryableWithSameKey(error)) actionKeyRef.current = null;
  }

  async function deleteBudget(budget: Budget): Promise<void> {
    const key = confirmKey();
    try {
      await apiDeleteIdempotent<void>(`/budgets/${budget.id}`, { idempotencyKey: key });
    } catch (error) {
      releaseKeyOnFailure(error);
      throw error;
    }
    actionKeyRef.current = null;
    setDialog(null);
    setNotice(`Budget deleted: ${budgetCategoryLabel(budget, categoriesById)}.`);
    invalidateBudgets();
  }

  function handleMonthSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const parsed = parseMonthInput(monthInput);
    if (!parsed.ok) {
      setMonthDraft({ forMonth: selectedMonth, value: monthInput, error: parsed.message });
      return;
    }
    setMonthDraft({ forMonth: parsed.month, value: monthInput, error: null });
    navigate(`/budgets?month=${parsed.month}`);
  }

  const heading = (
    <div>
      <h1 id="budgets-heading" className="text-2xl font-semibold tracking-tight">
        Budgets
      </h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        Monthly limits for all spending or for one expense category, each in its own currency.
      </p>
    </div>
  );

  const monthSelector = (
    <form
      onSubmit={handleMonthSubmit}
      noValidate
      className="flex flex-wrap items-end gap-3"
      aria-label="Choose budget month"
    >
      <TextField
        label="Month"
        name="month"
        inputMode="numeric"
        autoComplete="off"
        maxLength={7}
        placeholder="YYYY-MM"
        value={monthInput}
        onChange={(event) => {
          setMonthDraft({
            forMonth: selectedMonth,
            value: event.target.value,
            error: null,
          });
        }}
        hint="YYYY-MM"
        error={monthError}
        containerClassName="w-44"
      />
      <Button type="submit" variant="secondary">
        Show month
      </Button>
    </form>
  );

  const dialogStateLoading =
    budgetsQuery.isPending || categoriesQuery.isPending || currenciesQuery.isPending;
  const dialogStateError =
    budgetsQuery.error ?? categoriesQuery.error ?? currenciesQuery.error ?? null;

  let content: React.ReactNode;
  if (dialogStateLoading) {
    content = <LoadingState label="Loading budgets…" />;
  } else if (
    dialogStateError !== null &&
    (budgetsQuery.data === undefined ||
      categoriesQuery.data === undefined ||
      currenciesQuery.data === undefined)
  ) {
    content = (
      <ErrorState
        error={dialogStateError}
        title="Could not load budgets"
        onRetry={() => {
          if (budgetsQuery.isError) void budgetsQuery.refetch();
          if (categoriesQuery.isError) void categoriesQuery.refetch();
          if (currenciesQuery.isError) void currenciesQuery.refetch();
        }}
      />
    );
  } else {
    const items = budgetsQuery.data?.items ?? [];
    if (items.length === 0) {
      content = (
        <EmptyState
          title={`No budgets for ${monthLabel(selectedMonth)}`}
          description="Create an overall monthly budget or one for an expense category."
          action={
            <Button
              onClick={() => {
                openDialog({ kind: 'create' });
              }}
            >
              Add your first budget
            </Button>
          }
        />
      );
    } else {
      content = (
        <div className="space-y-4">
          {budgetsQuery.isError ? (
            <Alert variant="error" title="Could not refresh budgets">
              <p>The list below may be out of date.</p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                onClick={() => {
                  void budgetsQuery.refetch();
                }}
              >
                Try again
              </Button>
            </Alert>
          ) : null}
          <ul className="grid gap-3 lg:grid-cols-2">
            {items.map((budget) => (
              <li key={budget.id}>
                <BudgetCard
                  budget={budget}
                  category={
                    budget.categoryId === null
                      ? undefined
                      : categoriesById.get(budget.categoryId)
                  }
                  numberFormat={numberFormat}
                  currencyItems={currencyItems}
                  onEdit={(target) => {
                    openDialog({ kind: 'edit', budget: target });
                  }}
                  onDelete={(target) => {
                    openDialog({ kind: 'delete', budget: target });
                  }}
                />
              </li>
            ))}
          </ul>
        </div>
      );
    }
  }

  const deleteLabel =
    deleteTarget === null ? '' : budgetCategoryLabel(deleteTarget, categoriesById);
  const deleteMonth = deleteTarget === null ? budgetMonth : deleteTarget.month;

  return (
    <section aria-labelledby="budgets-heading" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {heading}
        <Button
          onClick={() => {
            openDialog({ kind: 'create' });
          }}
        >
          Add budget
        </Button>
      </div>

      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      <div className="flex flex-wrap items-end justify-between gap-3">
        {monthSelector}
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Showing budgets for{' '}
          <strong className="font-semibold text-slate-900 dark:text-slate-100">
            {monthLabel(selectedMonth)}
          </strong>{' '}
          ({selectedMonth}).
        </p>
      </div>

      {content}

      {createOpen && categoriesQuery.data !== undefined && currenciesQuery.data !== undefined ? (
        <BudgetFormDialog
          mode="create"
          categories={categories}
          currencies={currencyItems}
          selectedMonth={selectedMonth}
          defaultCurrency={defaultCurrency}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      ) : null}

      {editTarget !== null && categoriesQuery.data !== undefined && currenciesQuery.data !== undefined ? (
        <BudgetFormDialog
          mode="edit"
          budget={editTarget}
          categories={categories}
          currencies={currencyItems}
          selectedMonth={selectedMonth}
          defaultCurrency={defaultCurrency}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      ) : null}

      {deleteTarget !== null ? (
        <ConfirmDialog
          title={`Delete budget for ${deleteLabel}?`}
          description="Deleting a budget can’t be undone. It does not change any transactions."
          confirmLabel="Delete budget"
          confirmVariant="danger"
          errorContext="delete"
          onCancel={closeDialog}
          onConfirm={() => deleteBudget(deleteTarget)}
        >
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {deleteLabel} · {monthLabel(deleteMonth)} · limit{' '}
            <strong className="tabular-nums">
              {formatBudgetMoney(
                deleteTarget.limit,
                deleteTarget.currency,
                numberFormat,
                currencyItems,
              )}
            </strong>
          </p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
