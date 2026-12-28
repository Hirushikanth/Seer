import { useMemo, useState, type FormEvent } from 'react';
import {
  EmptyState,
  ErrorState,
  Link,
  LoadingState,
  RateDisclosure,
  TextField,
  TotalAmount,
  Button,
} from '../../components';
import { formatCurrencyMoney } from '../../lib/display';
import { formatDate } from '../../lib/format';
import { useCurrencies } from '../../lib/meta';
import { useLocation, useNavigate } from '../../lib/router';
import { useSession } from '../../lib/session-context';
import type { Category, TxnType } from '../../lib/ledger-types';
import { useDashboard, useDashboardCategories } from './dashboard-api';
import { DashboardAccountCard } from './DashboardAccountCard';
import { DashboardBudgetCard } from './DashboardBudgetCard';
import {
  currentBudgetMonth,
  isBudgetMonthValue,
  monthInputFromValue,
  monthLabel,
  parseMonthInput,
} from '../budgets/budget-payload';
import { TXN_TYPE_LABELS, accountPostings, formatPostedDate, shortId } from '../history/history-query';

const DEFAULT_NUMBER_FORMAT = '1,234.56';
const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD';

const LINK_BUTTON_CLASSES =
  'inline-flex items-center justify-center rounded-lg border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800';

const TYPE_BADGE_CLASSES: Readonly<Record<TxnType, string>> = {
  OPENING_BALANCE:
    'border-slate-300 bg-slate-100 text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
  INCOME:
    'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100',
  EXPENSE:
    'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-100',
  TRANSFER:
    'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-100',
  REFUND:
    'border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-100',
  REVERSAL:
    'border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100',
};

const SUMMARY_CARD_CLASSES =
  'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';

// Dashboard (#/dashboard): the default landing screen for signed-in users. Shows the selected
// month's totals (with missing-rate presentation), exchange difference as its own concept,
// per-account balances and valuations, spending by category, recent transactions, budget
// progress with warning states, and the rates-used disclosure. #/dashboard?month=YYYY-MM-01
// selects the month (defaults to the current month in the user's time zone).
export default function DashboardScreen() {
  const { user } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const currenciesQuery = useCurrencies();

  const numberFormat = user?.preferences.numberFormat ?? DEFAULT_NUMBER_FORMAT;
  const dateFormat = user?.preferences.dateFormat ?? DEFAULT_DATE_FORMAT;
  const timeZone = user?.timeZone ?? 'UTC';
  const reportingCurrency = user?.reportingCurrency ?? 'LKR';
  const currencyItems = currenciesQuery.data?.items ?? [];

  const requestedMonth = location.query.get('month');
  const selectedMonth =
    requestedMonth !== null && isBudgetMonthValue(requestedMonth)
      ? requestedMonth
      : currentBudgetMonth(timeZone);

  const dashboardQuery = useDashboard(selectedMonth);
  const categoriesQuery = useDashboardCategories();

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

  function handleMonthSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const parsed = parseMonthInput(monthInput);
    if (!parsed.ok) {
      setMonthDraft({ forMonth: selectedMonth, value: monthInput, error: parsed.message });
      return;
    }
    setMonthDraft({ forMonth: parsed.month, value: monthInput, error: null });
    navigate(`/dashboard?month=${parsed.month}`);
  }

  const heading = (
    <div>
      <h1 id="dashboard-heading" className="text-2xl font-semibold tracking-tight">
        Dashboard
      </h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        This month at a glance: balances, income and spending, budgets and recent activity.
      </p>
    </div>
  );

  const monthSelector = (
    <form
      onSubmit={handleMonthSubmit}
      noValidate
      className="flex flex-wrap items-end gap-3"
      aria-label="Choose dashboard month"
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

  if (
    dashboardQuery.isPending ||
    categoriesQuery.isPending ||
    currenciesQuery.isPending
  ) {
    return (
      <section aria-labelledby="dashboard-heading" className="space-y-5">
        {heading}
        {monthSelector}
        <LoadingState label="Loading dashboard…" />
      </section>
    );
  }

  const loadError =
    (dashboardQuery.data === undefined ? dashboardQuery.error : null) ??
    (categoriesQuery.data === undefined ? categoriesQuery.error : null) ??
    (currenciesQuery.data === undefined ? currenciesQuery.error : null);
  if (
    loadError !== null ||
    dashboardQuery.data === undefined ||
    categoriesQuery.data === undefined ||
    currenciesQuery.data === undefined
  ) {
    const error = loadError ?? new Error('Dashboard data is unavailable.');
    return (
      <section aria-labelledby="dashboard-heading" className="space-y-5">
        {heading}
        {monthSelector}
        <ErrorState
          error={error}
          title="Could not load dashboard"
          onRetry={() => {
            if (dashboardQuery.isError) void dashboardQuery.refetch();
            if (categoriesQuery.isError) void categoriesQuery.refetch();
            if (currenciesQuery.isError) void currenciesQuery.refetch();
          }}
        />
      </section>
    );
  }

  const dashboard = dashboardQuery.data;
  const accountsById = new Map(dashboard.accounts.map((account) => [account.id, account]));
  const allRates = [...dashboard.ratesUsed, ...dashboard.budgets.flatMap((budget) => budget.ratesUsed)];

  return (
    <section aria-labelledby="dashboard-heading" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">{heading}</div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        {monthSelector}
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Showing figures for{' '}
          <strong className="font-semibold text-slate-900 dark:text-slate-100">
            {monthLabel(selectedMonth)}
          </strong>{' '}
          ({selectedMonth}).
        </p>
      </div>

      <section aria-labelledby="dashboard-summary-heading" className="space-y-3">
        <h2 id="dashboard-summary-heading" className="text-lg font-semibold">
          Summary
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <article
            aria-labelledby="dashboard-net-worth"
            className={SUMMARY_CARD_CLASSES}
          >
            <h3 id="dashboard-net-worth" className="text-sm font-semibold">
              Net worth
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Your accounts converted to {reportingCurrency}. Exchange difference is not included.
            </p>
            <TotalAmount
              total={dashboard.netWorth}
              numberFormat={numberFormat}
              currencyItems={currencyItems}
              className="mt-3"
            />
          </article>

          <article
            aria-labelledby="dashboard-exchange-difference"
            className={SUMMARY_CARD_CLASSES}
          >
            <h3 id="dashboard-exchange-difference" className="text-sm font-semibold">
              Exchange difference
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              The reporting-currency value of hidden clearing accounts used for cross-currency
              transfers. It is shown separately from your account net worth and explains why a
              transfer at one rate and a later valuation at another do not match.
            </p>
            <TotalAmount
              total={dashboard.exchangeDifference}
              numberFormat={numberFormat}
              currencyItems={currencyItems}
              className="mt-3"
            />
          </article>

          <article aria-labelledby="dashboard-income" className={SUMMARY_CARD_CLASSES}>
            <h3 id="dashboard-income" className="text-sm font-semibold">
              Income
            </h3>
            <TotalAmount
              total={dashboard.income}
              numberFormat={numberFormat}
              currencyItems={currencyItems}
              className="mt-3"
            />
          </article>

          <article aria-labelledby="dashboard-expenses" className={SUMMARY_CARD_CLASSES}>
            <h3 id="dashboard-expenses" className="text-sm font-semibold">
              Net expenses
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Expenses net of refunds; transfers are not spending.
            </p>
            <TotalAmount
              total={dashboard.expenses}
              numberFormat={numberFormat}
              currencyItems={currencyItems}
              className="mt-3"
            />
          </article>

          <article aria-labelledby="dashboard-net-cash-flow" className={SUMMARY_CARD_CLASSES}>
            <h3 id="dashboard-net-cash-flow" className="text-sm font-semibold">
              Net cash flow
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Income minus net expenses for this month.
            </p>
            <TotalAmount
              total={dashboard.netCashFlow}
              numberFormat={numberFormat}
              currencyItems={currencyItems}
              className="mt-3"
            />
          </article>
        </div>
      </section>

      <section aria-labelledby="dashboard-accounts-heading" className="space-y-3">
        <h2 id="dashboard-accounts-heading" className="text-lg font-semibold">
          Accounts
        </h2>
        {dashboard.accounts.length === 0 ? (
          <EmptyState
            title="No accounts yet"
            description="Add an account to see its balance and reporting valuation here."
            action={
              <Link to="/accounts" className={LINK_BUTTON_CLASSES}>
                Go to Accounts
              </Link>
            }
          />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {dashboard.accounts.map((account) => (
              <li key={account.id}>
                <DashboardAccountCard
                  account={account}
                  numberFormat={numberFormat}
                  dateFormat={dateFormat}
                  currencyItems={currencyItems}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="dashboard-spending-heading" className="space-y-3">
        <h2 id="dashboard-spending-heading" className="text-lg font-semibold">
          Spending by category
        </h2>
        {dashboard.spendingByCategory.length === 0 ? (
          <EmptyState
            title={`No spending for ${monthLabel(selectedMonth)}`}
            description="Expense transactions and refunds for this month will appear here."
          />
        ) : (
          <ul className="space-y-3">
            {dashboard.spendingByCategory.map((item) => {
              const category = categoriesById.get(item.categoryId);
              const name = category?.name ?? 'Unknown category';
              const headingId = `dashboard-spending-${item.categoryId}`;
              return (
                <li key={item.categoryId}>
                  <article aria-labelledby={headingId} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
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
      </section>

      <section aria-labelledby="dashboard-budgets-heading" className="space-y-3">
        <h2 id="dashboard-budgets-heading" className="text-lg font-semibold">
          Budgets
        </h2>
        {dashboard.budgets.length === 0 ? (
          <EmptyState
            title={`No budgets for ${monthLabel(selectedMonth)}`}
            description="Create an overall monthly budget or one for an expense category."
            action={
              <Link to="/budgets" className={LINK_BUTTON_CLASSES}>
                Go to Budgets
              </Link>
            }
          />
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {dashboard.budgets.map((budget) => (
              <li key={budget.id}>
                <DashboardBudgetCard
                  budget={budget}
                  category={
                    budget.categoryId === null ? undefined : categoriesById.get(budget.categoryId)
                  }
                  numberFormat={numberFormat}
                  dateFormat={dateFormat}
                  currencyItems={currencyItems}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="dashboard-recent-heading" className="space-y-3">
        <h2 id="dashboard-recent-heading" className="text-lg font-semibold">
          Recent transactions
        </h2>
        {dashboard.recent.length === 0 ? (
          <EmptyState
            title="No transactions yet"
            description="Posted income, expenses, transfers and refunds will appear here."
            action={
              <Link to="/entry" className={LINK_BUTTON_CLASSES}>
                New entry
              </Link>
            }
          />
        ) : (
          <ul aria-label="Recent transactions" className="space-y-3">
            {dashboard.recent.map((transaction) => {
              const postings = accountPostings(transaction);
              return (
                <li
                  key={transaction.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${TYPE_BADGE_CLASSES[transaction.type]}`}
                        >
                          {TXN_TYPE_LABELS[transaction.type]}
                        </span>
                        <span className="font-medium break-words text-slate-900 dark:text-slate-100">
                          {transaction.payee ?? 'No payee'}
                        </span>
                      </div>
                      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-600 dark:text-slate-400">
                        <span>Effective {formatDate(transaction.date, dateFormat)}</span>
                        {transaction.type === 'REVERSAL' ? (
                          <span>Posted {formatPostedDate(transaction.postedAt, dateFormat)}</span>
                        ) : null}
                      </p>
                    </div>
                    <ul aria-label="Amounts" className="space-y-0.5 text-sm font-medium sm:text-right">
                      {postings.map((posting, index) => (
                        <li key={`${posting.accountId ?? 'account'}-${String(index)}`}>
                          <span className="font-normal text-slate-600 dark:text-slate-400">
                            {accountsById.get(posting.accountId ?? '')?.name ?? 'Account'}:{' '}
                          </span>
                          <span className="tabular-nums">
                            {formatCurrencyMoney(posting.amount, posting.currency, numberFormat, currencyItems)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="mt-2">
                    <Link
                      to={`/history?transaction=${encodeURIComponent(transaction.id)}`}
                      aria-label={`View transaction ${shortId(transaction.id)} in history`}
                      className="rounded-sm text-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
                    >
                      View in history
                    </Link>
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="dashboard-rates-heading" className="space-y-2">
        <h2 id="dashboard-rates-heading" className="text-lg font-semibold">
          Rates used
        </h2>
        <RateDisclosure rates={allRates} dateFormat={dateFormat} />
      </section>
    </section>
  );
}
