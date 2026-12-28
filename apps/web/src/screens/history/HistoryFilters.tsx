import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '../../components/Button';
import { DateInput } from '../../components/DateInput';
import { MoneyInput } from '../../components/MoneyInput';
import { Select, type SelectOption } from '../../components/Select';
import { TextField } from '../../components/TextField';
import { decimalPlacesFor } from '../../lib/meta';
import type { CurrencyItem } from '../../lib/types';
import {
  EMPTY_HISTORY_FILTERS,
  HISTORY_FILTER_FIELDS,
  MIN_HISTORY_DATE,
  SEARCH_MAX_CODE_POINTS,
  TXN_TYPES,
  TXN_TYPE_LABELS,
  validateHistoryFilters,
  type HistoryFilterErrors,
  type HistoryFilterField,
  type HistoryFilterValues,
  type HistoryQueryParams,
} from './history-query';
import type { AccountDto, CategoryDto, TagDto } from '../../lib/ledger-types';

export interface HistoryFiltersProps {
  readonly values: HistoryFilterValues;
  readonly onChange: (next: HistoryFilterValues) => void;
  readonly today: string;
  readonly accounts: readonly AccountDto[];
  readonly categories: readonly CategoryDto[];
  readonly tags: readonly TagDto[];
  readonly currencies: readonly CurrencyItem[];
  /** 422 field errors from GET /transactions, merged over local validation errors. */
  readonly serverErrors: HistoryFilterErrors;
  readonly onApply: (query: HistoryQueryParams) => void;
  readonly onReset: () => void;
}

interface CategoryOption {
  readonly id: string;
  readonly label: string;
}

function buildCategoryOptions(categories: readonly CategoryDto[]): CategoryOption[] {
  const known = new Set(categories.map((category) => category.id));
  const children = new Map<string | null, CategoryDto[]>();
  for (const category of categories) {
    const parentKey =
      category.parentId !== null && known.has(category.parentId) ? category.parentId : null;
    const list = children.get(parentKey) ?? [];
    list.push(category);
    children.set(parentKey, list);
  }
  const options: CategoryOption[] = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null, depth: number): void => {
    const list = [...(children.get(parentId) ?? [])].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const category of list) {
      if (visited.has(category.id)) continue;
      visited.add(category.id);
      const indent = depth === 0 ? '' : `${'— '.repeat(depth)}`;
      const archived = category.archivedAt !== null ? ' (archived)' : '';
      options.push({ id: category.id, label: `${indent}${category.name}${archived}` });
      visit(category.id, depth + 1);
    }
  };
  visit(null, 0);
  for (const category of categories) {
    if (visited.has(category.id)) continue;
    visited.add(category.id);
    const archived = category.archivedAt !== null ? ' (archived)' : '';
    options.push({ id: category.id, label: `${category.name}${archived}` });
  }
  return options;
}

// Filter bar for GET /transactions. Every filter maps 1:1 to a contract query parameter and
// all filters combine with AND; empty controls are omitted from the query entirely.
export function HistoryFilters({
  values,
  onChange,
  today,
  accounts,
  categories,
  tags,
  currencies,
  serverErrors,
  onApply,
  onReset,
}: HistoryFiltersProps) {
  const [localErrors, setLocalErrors] = useState<HistoryFilterErrors>({});
  const errors: HistoryFilterErrors = { ...localErrors, ...serverErrors };

  const categoryOptions = useMemo(() => buildCategoryOptions(categories), [categories]);
  const accountOptions = useMemo<SelectOption[]>(
    () =>
      accounts.map((account) => ({
        value: account.id,
        label: `${account.name} (${account.currency})${account.status === 'ARCHIVED' ? ' (archived)' : ''}`,
      })),
    [accounts],
  );
  const tagOptions = useMemo<SelectOption[]>(
    () =>
      tags.map((tag) => ({
        value: tag.id,
        label: `${tag.name}${tag.archivedAt !== null ? ' (archived)' : ''}`,
      })),
    [tags],
  );
  const typeOptions = useMemo<SelectOption[]>(
    () => TXN_TYPES.map((type) => ({ value: type, label: TXN_TYPE_LABELS[type] })),
    [],
  );
  const currencyOptions = useMemo<SelectOption[]>(
    () => currencies.map((item) => ({ value: item.code, label: item.code })),
    [currencies],
  );

  const amountDecimalPlaces =
    values.currency === '' ? 2 : (decimalPlacesFor(values.currency, currencies) ?? 2);

  function clearFieldError(field: HistoryFilterField): void {
    setLocalErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function updateField(field: HistoryFilterField, value: string): void {
    clearFieldError(field);
    onChange({ ...values, [field]: value });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const result = validateHistoryFilters(values, {
      today,
      decimalPlacesFor: (currency) => decimalPlacesFor(currency, currencies),
    });
    setLocalErrors(result.errors);
    if (result.query !== null) onApply(result.query);
  }

  function handleReset(): void {
    setLocalErrors({});
    onChange(EMPTY_HISTORY_FILTERS);
    onReset();
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-labelledby="history-filters-heading"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="history-filters-heading" className="text-lg font-semibold">
          Filters
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          All filters combine (AND). Leave a field empty to ignore it.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <TextField
          label="Search history"
          value={values.q}
          onChange={(event) => updateField('q', event.target.value)}
          error={errors.q ?? null}
          hint={`Matches payee, notes, category names and tag names. Literal text, up to ${String(SEARCH_MAX_CODE_POINTS)} characters.`}
          autoComplete="off"
          containerClassName="sm:col-span-2 lg:col-span-3"
        />
        <DateInput
          label="From date"
          value={values.from}
          onValueChange={(value) => updateField('from', value)}
          minDate={MIN_HISTORY_DATE}
          maxDate={today}
          error={errors.from ?? null}
          hint="YYYY-MM-DD, inclusive"
          containerClassName="space-y-1.5"
        />
        <DateInput
          label="To date"
          value={values.to}
          onValueChange={(value) => updateField('to', value)}
          minDate={MIN_HISTORY_DATE}
          maxDate={today}
          error={errors.to ?? null}
          hint="YYYY-MM-DD, inclusive, not in the future"
          containerClassName="space-y-1.5"
        />
        <Select
          label="Type"
          value={values.type}
          onChange={(event) => updateField('type', event.target.value)}
          options={typeOptions}
          placeholder="Any type"
          error={errors.type ?? null}
        />
        <Select
          label="Account"
          value={values.accountId}
          onChange={(event) => updateField('accountId', event.target.value)}
          options={accountOptions}
          placeholder="Any account"
          error={errors.accountId ?? null}
        />
        <Select
          label="Category (includes subcategories)"
          value={values.categoryId}
          onChange={(event) => updateField('categoryId', event.target.value)}
          options={categoryOptions.map((option) => ({
            value: option.id,
            label: option.label,
          }))}
          placeholder="Any category"
          hint="Includes the selected category and all of its subcategories."
          error={errors.categoryId ?? null}
        />
        <Select
          label="Tag"
          value={values.tagId}
          onChange={(event) => updateField('tagId', event.target.value)}
          options={tagOptions}
          placeholder="Any tag"
          error={errors.tagId ?? null}
        />
        <Select
          label="Currency"
          value={values.currency}
          onChange={(event) => updateField('currency', event.target.value)}
          options={currencyOptions}
          placeholder="Any currency"
          hint="Required when filtering by amount."
          error={errors.currency ?? null}
        />
        <MoneyInput
          label="Minimum amount"
          value={values.minAmount}
          onValueChange={(value) => updateField('minAmount', value)}
          decimalPlaces={amountDecimalPlaces}
          {...(values.currency === '' ? {} : { currency: values.currency })}
          mode="NON_NEGATIVE"
          error={errors.minAmount ?? null}
          hint="Absolute account-posting amount, non-negative."
        />
        <MoneyInput
          label="Maximum amount"
          value={values.maxAmount}
          onValueChange={(value) => updateField('maxAmount', value)}
          decimalPlaces={amountDecimalPlaces}
          {...(values.currency === '' ? {} : { currency: values.currency })}
          mode="NON_NEGATIVE"
          error={errors.maxAmount ?? null}
          hint="Absolute account-posting amount, non-negative."
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit">Apply filters</Button>
        <Button variant="secondary" onClick={handleReset}>
          Reset filters
        </Button>
        {HISTORY_FILTER_FIELDS.some((field) => values[field] !== '') ? (
          <span className="text-sm text-slate-600 dark:text-slate-400">
            Edits take effect when you apply filters.
          </span>
        ) : null}
      </div>
    </form>
  );
}
