import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  Alert,
  Button,
  DateInput,
  EmptyState,
  ErrorState,
  LoadingState,
  RateDisclosure,
  Select,
  TotalAmount,
} from '../../components';
import {
  apiErrorMessage,
  apiErrorRequestId,
  apiGet,
} from '../../lib/api-client';
import { formatDate, todayIsoDate } from '../../lib/format';
import { useCurrencies } from '../../lib/meta';
import { useLocation, useNavigate } from '../../lib/router';
import { useSession } from '../../lib/session-context';
import type { NumberFormat } from '../../lib/types';
import type { Category, CategoryList } from '../../lib/ledger-types';
import {
  fetchBalanceReport,
  fetchCategoryReport,
  fetchIncomeExpenseReport,
  REPORTS_QUERY_KEY,
  type ReportRange,
  type ReportView,
} from './reports-api';
import {
  INTERVAL_LABELS,
  REPORT_INTERVALS,
  REPORT_MIN_DATE,
  REPORT_VIEWS,
  periodLabel,
  reportFieldErrorsFromApi,
  resolveReportRange,
  validateReportRange,
  type ReportField,
  type ReportFieldErrors,
} from './reports-payload';

const CATEGORIES_QUERY_KEY = ['categories'] as const;

function useReportCategories() {
  return useQuery({
    queryKey: CATEGORIES_QUERY_KEY,
    queryFn: () => apiGet<CategoryList>('/categories', { query: { includeArchived: true } }),
  });
}

const DEFAULT_NUMBER_FORMAT: NumberFormat = '1,234.56';
const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD';

const CARD_CLASSES =
  'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';

const TAB_CLASSES =
  'rounded-lg border px-3 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-slate-900';

// Reports (#/reports): range (from/to inclusive, YYYY-MM-DD) + interval (day/week/month/year)
// and three tabbed views — income vs expense, category breakdown and balance history. Every
// total uses the missing-rate presentation (converted subtotal + uncovered warning or separate
// currencies, never an invented combined total) and each report shows its ratesUsed disclosure.
export default function ReportsScreen() {
  const { user } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const currenciesQuery = useCurrencies();
  const categoriesQuery = useReportCategories();

  const dateFormat = user?.preferences.dateFormat ?? DEFAULT_DATE_FORMAT;
  const numberFormat = user?.preferences.numberFormat ?? DEFAULT_NUMBER_FORMAT;
  const timeZone = user?.timeZone ?? 'UTC';
  const today = todayIsoDate(timeZone);
  const currencyItems = currenciesQuery.data?.items ?? [];

  const applied = resolveReportRange(location.query, { timeZone, today });
  const appliedKey = `${applied.from}|${applied.to}|${applied.interval}`;
  const [draft, setDraft] = useState<{
    readonly key: string;
    readonly values: ReportRange;
    readonly errors: ReportFieldErrors;
  }>(() => ({ key: appliedKey, values: applied, errors: {} }));
  const values = draft.key === appliedKey ? draft.values : applied;
  const draftErrors = draft.key === appliedKey ? draft.errors : {};

  const [view, setView] = useState<ReportView>('income-expense');
  const tabRefs = useRef<Record<ReportView, HTMLButtonElement | null>>({
    'income-expense': null,
    categories: null,
    'balance-history': null,
  });

  const queryKey = (name: ReportView, range: ReportRange) =>
    [...REPORTS_QUERY_KEY, name, range.from, range.to, range.interval] as const;

  const incomeExpenseQuery = useQuery({
    queryKey: queryKey('income-expense', applied),
    queryFn: ({ signal }) => fetchIncomeExpenseReport(applied, signal),
    enabled: view === 'income-expense',
  });
  const categoriesReportQuery = useQuery({
    queryKey: queryKey('categories', applied),
    queryFn: ({ signal }) => fetchCategoryReport(applied, signal),
    enabled: view === 'categories',
  });
  const balanceQuery = useQuery({
    queryKey: queryKey('balance-history', applied),
    queryFn: ({ signal }) => fetchBalanceReport(applied, signal),
    enabled: view === 'balance-history',
  });

  const activeError =
    view === 'income-expense'
      ? incomeExpenseQuery.error
      : view === 'categories'
        ? categoriesReportQuery.error
        : balanceQuery.error;
  const activePending =
    view === 'income-expense'
      ? incomeExpenseQuery.isPending
      : view === 'categories'
        ? categoriesReportQuery.isPending
        : balanceQuery.isPending;
  const activeErrorPresent =
    view === 'income-expense'
      ? incomeExpenseQuery.isError
      : view === 'categories'
        ? categoriesReportQuery.isError
        : balanceQuery.isError;

  function retryActive(): void {
    if (view === 'income-expense') void incomeExpenseQuery.refetch();
    else if (view === 'categories') void categoriesReportQuery.refetch();
    else void balanceQuery.refetch();
  }

  function updateField(field: ReportField, value: string): void {
    setDraft((previous) => {
      const base =
        previous.key === appliedKey
          ? previous
          : { key: appliedKey, values: applied, errors: {} as ReportFieldErrors };
      const errors = { ...base.errors };
      delete errors[field];
      return {
        key: appliedKey,
        values: { ...base.values, [field]: value } as ReportRange,
        errors,
      };
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const errors = validateReportRange(values, today);
    setDraft({ key: appliedKey, values, errors });
    if (Object.keys(errors).length > 0) return;
    navigate(
      `/reports?from=${encodeURIComponent(values.from)}&to=${encodeURIComponent(values.to)}&interval=${values.interval}`,
    );
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % REPORT_VIEWS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + REPORT_VIEWS.length) % REPORT_VIEWS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = REPORT_VIEWS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = REPORT_VIEWS[nextIndex];
    if (next === undefined) return;
    setView(next.id);
    tabRefs.current[next.id]?.focus();
  }

  const serverErrors = reportFieldErrorsFromApi(activeError);
  const hasServerErrors = Object.keys(serverErrors).length > 0;
  const fieldError = (field: ReportField): string | null =>
    draftErrors[field] ?? serverErrors[field] ?? null;

  const heading = (
    <div>
      <h1 id="reports-heading" className="text-2xl font-semibold tracking-tight">
        Reports
      </h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        Income against expenses, category breakdown and balance history for a chosen range.
      </p>
    </div>
  );

  if (currenciesQuery.isPending) {
    return (
      <section aria-labelledby="reports-heading" className="space-y-5">
        {heading}
        <LoadingState label="Loading reports…" />
      </section>
    );
  }
  if (
    currenciesQuery.data === undefined ||
    (currenciesQuery.isError && currenciesQuery.error !== null)
  ) {
    return (
      <section aria-labelledby="reports-heading" className="space-y-5">
        {heading}
        {currenciesQuery.data === undefined ? (
          <ErrorState
            error={currenciesQuery.error ?? new Error('Currency data is unavailable.')}
            title="Could not load reports"
            onRetry={() => void currenciesQuery.refetch()}
          />
        ) : (
          <LoadingState label="Loading reports…" />
        )}
      </section>
    );
  }

  function renderTotalCard(label: string, total: Parameters<typeof TotalAmount>[0]['total'], key: string): ReactNode {
    return (
      <div key={key}>
        <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
        <dd>
          <TotalAmount
            total={total}
            numberFormat={numberFormat}
            currencyItems={currencyItems}
            className="mt-1"
          />
        </dd>
      </div>
    );
  }

  function renderIncomeExpense(): ReactNode {
    const data = incomeExpenseQuery.data;
    if (activePending) return <LoadingState label="Loading income and expenses…" />;
    if (activeErrorPresent && activeError !== null && !hasServerErrors) {
      return <ErrorState error={activeError} title="Could not load report" onRetry={retryActive} />;
    }
    if (data === undefined) return null;
    return (
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Flows use each transaction's effective date. A reversal is counted in the period of the
          original transaction's effective date; its posting date is shown on the History row.
        </p>
        {data.periods.length === 0 ? (
          <EmptyState
            title="No periods in this range"
            description="Adjust the range or interval to see income and expenses."
          />
        ) : (
          <ul className="space-y-3">
            {data.periods.map((period, index) => {
              const headingId = `report-period-${String(index)}`;
              return (
                <li key={`${period.from}-${period.to}-${String(index)}`}>
                  <article aria-labelledby={headingId} className={CARD_CLASSES}>
                    <h3 id={headingId} className="text-base font-semibold">
                      {periodLabel(period.from, period.to, dateFormat)}
                    </h3>
                    <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                      {renderTotalCard('Income', period.income, 'income')}
                      {renderTotalCard('Net expenses', period.expenses, 'expenses')}
                      {renderTotalCard('Net cash flow', period.netCashFlow, 'net')}
                    </dl>
                  </article>
                </li>
              );
            })}
          </ul>
        )}
        <RateDisclosure rates={data.ratesUsed} dateFormat={dateFormat} />
      </div>
    );
  }

  function renderCategories(): ReactNode {
    const data = categoriesReportQuery.data;
    if (activePending) return <LoadingState label="Loading category breakdown…" />;
    if (activeErrorPresent && activeError !== null && !hasServerErrors) {
      return <ErrorState error={activeError} title="Could not load report" onRetry={retryActive} />;
    }
    if (data === undefined) return null;
    const categoriesById = new Map<string, Category>(
      (categoriesQuery.data?.items ?? []).map((category) => [category.id, category]),
    );
    return (
      <div className="space-y-4">
        {data.items.length === 0 ? (
          <EmptyState
            title="No category activity in this range"
            description="Expenses and refunds posted in the range will appear here."
          />
        ) : (
          <ul className="space-y-3">
            {data.items.map((item) => {
              const category = categoriesById.get(item.categoryId);
              const name = category?.name ?? 'Unknown category';
              const headingId = `report-category-${item.categoryId}`;
              return (
                <li key={item.categoryId}>
                  <article aria-labelledby={headingId} className={CARD_CLASSES}>
                    <h3 id={headingId} className="text-base font-semibold break-words">
                      {name}
                      {category?.archivedAt != null ? ' (archived)' : ''}
                    </h3>
                    <TotalAmount
                      total={item.total}
                      numberFormat={numberFormat}
                      currencyItems={currencyItems}
                      className="mt-2"
                    />
                  </article>
                </li>
              );
            })}
          </ul>
        )}
        <RateDisclosure rates={data.ratesUsed} dateFormat={dateFormat} />
      </div>
    );
  }

  function renderBalanceHistory(): ReactNode {
    const data = balanceQuery.data;
    if (activePending) return <LoadingState label="Loading balance history…" />;
    if (activeErrorPresent && activeError !== null && !hasServerErrors) {
      return <ErrorState error={activeError} title="Could not load report" onRetry={retryActive} />;
    }
    if (data === undefined) return null;
    return (
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Stocks are valued at each period-end date. Exchange difference is the reporting-currency
          value of hidden clearing accounts used for cross-currency transfers, shown separately
          from net worth.
        </p>
        {data.points.length === 0 ? (
          <EmptyState
            title="No balance history points in this range"
            description="Adjust the range or interval to see period-end net worth."
          />
        ) : (
          <ul className="space-y-3">
            {data.points.map((point, index) => {
              const headingId = `report-balance-${String(index)}`;
              return (
                <li key={`${point.date}-${String(index)}`}>
                  <article aria-labelledby={headingId} className={CARD_CLASSES}>
                    <h3 id={headingId} className="text-base font-semibold">
                      Period end {formatDate(point.date, dateFormat)}
                    </h3>
                    <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                      {renderTotalCard('Net worth', point.netWorth, 'netWorth')}
                      {renderTotalCard('Exchange difference', point.exchangeDifference, 'fx')}
                    </dl>
                  </article>
                </li>
              );
            })}
          </ul>
        )}
        <RateDisclosure rates={data.ratesUsed} dateFormat={dateFormat} />
      </div>
    );
  }

  return (
    <section aria-labelledby="reports-heading" className="space-y-5">
      {heading}

      <form
        onSubmit={handleSubmit}
        noValidate
        aria-label="Report range"
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      >
        <DateInput
          label="From"
          name="from"
          value={values.from}
          onValueChange={(value) => updateField('from', value)}
          minDate={REPORT_MIN_DATE}
          maxDate={today}
          error={fieldError('from')}
          containerClassName="w-44"
        />
        <DateInput
          label="To"
          name="to"
          value={values.to}
          onValueChange={(value) => updateField('to', value)}
          minDate={REPORT_MIN_DATE}
          maxDate={today}
          error={fieldError('to')}
          containerClassName="w-44"
        />
        <Select
          label="Interval"
          name="interval"
          value={values.interval}
          onChange={(event) => updateField('interval', event.target.value)}
          options={REPORT_INTERVALS.map((interval) => ({
            value: interval,
            label: INTERVAL_LABELS[interval],
          }))}
          error={fieldError('interval')}
          containerClassName="w-36"
        />
        <Button type="submit" variant="secondary">
          Show report
        </Button>
      </form>

      <p className="text-sm text-slate-600 dark:text-slate-400">
        Showing{' '}
        <strong className="font-semibold text-slate-900 dark:text-slate-100">
          {formatDate(applied.from, dateFormat)} to {formatDate(applied.to, dateFormat)}
        </strong>{' '}
        · grouped by {INTERVAL_LABELS[applied.interval].toLowerCase()}.
      </p>

      {activeErrorPresent && activeError !== null && hasServerErrors ? (
        <Alert variant="error" title="Check the report range">
          <p>{apiErrorMessage(activeError)}</p>
          {apiErrorRequestId(activeError) !== null ? (
            <p className="mt-1 text-xs opacity-80">
              Reference: {apiErrorRequestId(activeError)}
            </p>
          ) : null}
        </Alert>
      ) : null}

      <div
        role="tablist"
        aria-label="Report view"
        className="flex flex-wrap gap-2"
      >
        {REPORT_VIEWS.map((option, index) => {
          const selected = option.id === view;
          return (
            <button
              key={option.id}
              ref={(element) => {
                tabRefs.current[option.id] = element;
              }}
              type="button"
              role="tab"
              id={`report-tab-${option.id}`}
              aria-selected={selected}
              aria-controls={`report-panel-${option.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setView(option.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`${TAB_CLASSES} ${
                selected
                  ? 'border-emerald-700 bg-emerald-700 text-white'
                  : 'border-slate-500 bg-white text-slate-800 hover:bg-slate-100 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>

      {REPORT_VIEWS.map((option) => (
        <section
          key={option.id}
          role="tabpanel"
          id={`report-panel-${option.id}`}
          aria-labelledby={`report-tab-${option.id}`}
          hidden={option.id !== view}
          tabIndex={0}
          className="rounded-xl border border-slate-200 bg-white p-4 focus:outline-none dark:border-slate-800 dark:bg-slate-900"
        >
          <h2 className="mb-3 text-lg font-semibold">{option.label}</h2>
          {option.id === view ? (
            option.id === 'income-expense'
              ? renderIncomeExpense()
              : option.id === 'categories'
                ? renderCategories()
                : renderBalanceHistory()
          ) : null}
        </section>
      ))}
    </section>
  );
}
