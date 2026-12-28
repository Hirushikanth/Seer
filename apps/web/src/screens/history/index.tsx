import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Link } from '../../components/Router';
import { EmptyState, ErrorState, LoadingState } from '../../components/States';
import { apiErrorMessage, apiGet, newIdempotencyKey } from '../../lib/api-client';
import { formatDate, todayIsoDate } from '../../lib/format';
import { decimalPlacesFor, useCurrencies } from '../../lib/meta';
import { navigate, useLocation } from '../../lib/router';
import { useSession } from '../../lib/session-context';
import type { DateFormat, NumberFormat } from '../../lib/types';
import { HistoryFilters } from './HistoryFilters';
import { HistoryRow } from './HistoryRow';
import { ReverseDialog } from './ReverseDialog';
import {
  EMPTY_HISTORY_FILTERS,
  filterFieldErrorsFromApi,
  isInvalidCursorError,
  shortId,
  type HistoryFilterValues,
  type HistoryQueryParams,
} from './history-query';
import type {
  AccountDto,
  AccountListDto,
  CategoryDto,
  CategoryListDto,
  TagDto,
  TagListDto,
  TransactionDto,
  TransactionListDto,
} from '../../lib/ledger-types';

const LINK_CLASSES =
  'rounded-sm font-medium underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400';

interface TransactionMaps {
  readonly accounts: ReadonlyMap<string, AccountDto>;
  readonly categories: ReadonlyMap<string, CategoryDto>;
  readonly tags: ReadonlyMap<string, TagDto>;
}

interface LinkedTransactionPanelProps extends TransactionMaps {
  readonly id: string;
  readonly dateFormat: DateFormat;
  readonly numberFormat: NumberFormat;
  readonly decimalPlacesFor: (currency: string) => number | null;
  readonly onReverse: (transaction: TransactionDto) => void;
}

// In-page detail for a linked original/reversal/correction reached via #/history?transaction=id.
function LinkedTransactionPanel({
  id,
  dateFormat,
  numberFormat,
  accounts,
  categories,
  tags,
  decimalPlacesFor: decimalFor,
  onReverse,
}: LinkedTransactionPanelProps) {
  const linkedQuery = useQuery({
    queryKey: ['history', 'linked', id],
    queryFn: () => apiGet<TransactionDto>(`/transactions/${encodeURIComponent(id)}`),
  });

  return (
    <section
      aria-labelledby="history-linked-heading"
      className="space-y-3 rounded-xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-800 dark:bg-emerald-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="history-linked-heading" className="text-lg font-semibold">
          Linked transaction
        </h2>
        <Button variant="secondary" size="sm" onClick={() => navigate('/history')}>
          Close linked transaction
        </Button>
      </div>
      {linkedQuery.isPending ? <LoadingState label="Loading transaction…" /> : null}
      {linkedQuery.isError ? (
        <ErrorState
          error={linkedQuery.error}
          title="Could not load the linked transaction"
          onRetry={() => void linkedQuery.refetch()}
        />
      ) : null}
      {linkedQuery.data !== undefined ? (
        <ul aria-label="Linked transaction">
          <HistoryRow
            transaction={linkedQuery.data}
            dateFormat={dateFormat}
            numberFormat={numberFormat}
            accounts={accounts}
            categories={categories}
            tags={tags}
            decimalPlacesFor={decimalFor}
            onReverse={onReverse}
          />
        </ul>
      ) : null}
    </section>
  );
}

export default function HistoryScreen() {
  const session = useSession();
  const location = useLocation();
  const queryClient = useQueryClient();

  const dateFormat: DateFormat = session.user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const numberFormat: NumberFormat = session.user?.preferences.numberFormat ?? '1,234.56';
  const timeZone = session.user?.timeZone ?? 'UTC';
  const today = todayIsoDate(timeZone);

  const currenciesQuery = useCurrencies();
  const currencyItems = useMemo(
    () => currenciesQuery.data?.items ?? [],
    [currenciesQuery.data],
  );

  const accountsQuery = useQuery({
    queryKey: ['history', 'options', 'accounts'],
    queryFn: () => apiGet<AccountListDto>('/accounts'),
  });
  const categoriesQuery = useQuery({
    queryKey: ['history', 'options', 'categories'],
    queryFn: () =>
      apiGet<CategoryListDto>('/categories', { query: { includeArchived: 'true' } }),
  });
  const tagsQuery = useQuery({
    queryKey: ['history', 'options', 'tags'],
    queryFn: () => apiGet<TagListDto>('/tags', { query: { includeArchived: 'true' } }),
  });

  const accounts = useMemo(() => accountsQuery.data?.items ?? [], [accountsQuery.data]);
  const categories = useMemo(() => categoriesQuery.data?.items ?? [], [categoriesQuery.data]);
  const tags = useMemo(() => tagsQuery.data?.items ?? [], [tagsQuery.data]);

  const accountsById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  );
  const categoriesById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  const tagsById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);

  const decimalFor = useCallback(
    (currency: string) => decimalPlacesFor(currency, currencyItems),
    [currencyItems],
  );

  const [filterValues, setFilterValues] = useState<HistoryFilterValues>(EMPTY_HISTORY_FILTERS);
  const [appliedQuery, setAppliedQuery] = useState<HistoryQueryParams>({});
  const [cursors, setCursors] = useState<readonly (string | null)[]>([null]);
  const [pageError, setPageError] = useState<unknown>(null);
  const [reverseAttempt, setReverseAttempt] = useState<{
    readonly transaction: TransactionDto;
    readonly key: string;
  } | null>(null);
  const [reversal, setReversal] = useState<TransactionDto | null>(null);

  const cursor = cursors[cursors.length - 1] ?? null;
  const requestQuery: HistoryQueryParams =
    cursor === null ? appliedQuery : { ...appliedQuery, cursor };

  const historyQuery = useQuery({
    queryKey: ['history', 'list', appliedQuery, cursor],
    queryFn: async () => {
      try {
        return await apiGet<TransactionListDto>('/transactions', { query: requestQuery });
      } catch (error) {
        // An expired/foreign cursor (400 INVALID_CURSOR) resets pagination to the first page
        // with an error rather than stranding the user on a broken page.
        if (isInvalidCursorError(error) && cursor !== null) {
          setPageError(error);
          setCursors([null]);
        }
        throw error;
      }
    },
  });

  const queryError = historyQuery.error;
  const serverErrors = useMemo(() => filterFieldErrorsFromApi(queryError), [queryError]);
  const hasServerErrors = Object.keys(serverErrors).length > 0;
  const invalidCursorError = isInvalidCursorError(queryError);
  const resettingCursor = invalidCursorError && cursor !== null;
  const showErrorState = queryError !== null && !hasServerErrors && !resettingCursor;

  const optionsFailed = accountsQuery.isError || categoriesQuery.isError || tagsQuery.isError;

  function retryOptions(): void {
    if (accountsQuery.isError) void accountsQuery.refetch();
    if (categoriesQuery.isError) void categoriesQuery.refetch();
    if (tagsQuery.isError) void tagsQuery.refetch();
  }

  function handleApply(query: HistoryQueryParams): void {
    setPageError(null);
    setAppliedQuery(query);
    setCursors([null]);
  }

  function handleReset(): void {
    setPageError(null);
    setAppliedQuery({});
    setCursors([null]);
  }

  function handleNext(): void {
    const next = historyQuery.data?.nextCursor ?? null;
    if (next === null) return;
    setPageError(null);
    setCursors((previous) => [...previous, next]);
  }

  function handleNewer(): void {
    setPageError(null);
    setCursors((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous));
  }

  function openReverse(transaction: TransactionDto): void {
    setReverseAttempt({ transaction, key: newIdempotencyKey() });
  }

  function handleReversed(created: TransactionDto): void {
    setReverseAttempt(null);
    setReversal(created);
    void queryClient.invalidateQueries({ queryKey: ['history', 'list'] });
    void queryClient.invalidateQueries({ queryKey: ['history', 'linked'] });
  }

  function handleReverseConflict(): void {
    void queryClient.invalidateQueries({ queryKey: ['history', 'list'] });
  }

  const linkedId = location.query.get('transaction');
  const data = historyQuery.data;

  return (
    <section aria-labelledby="history-heading" className="space-y-5">
      <div>
        <h1 id="history-heading" className="text-2xl font-semibold tracking-tight">
          History
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Search posted transactions, newest first. Every filter combines with AND.
        </p>
      </div>

      {linkedId !== null ? (
        <LinkedTransactionPanel
          id={linkedId}
          dateFormat={dateFormat}
          numberFormat={numberFormat}
          accounts={accountsById}
          categories={categoriesById}
          tags={tagsById}
          decimalPlacesFor={decimalFor}
          onReverse={openReverse}
        />
      ) : null}

      <HistoryFilters
        values={filterValues}
        onChange={setFilterValues}
        today={today}
        accounts={accounts}
        categories={categories}
        tags={tags}
        currencies={currencyItems}
        serverErrors={serverErrors}
        onApply={handleApply}
        onReset={handleReset}
      />

      {optionsFailed ? (
        <Alert variant="warning" title="Some filter options could not be loaded">
          <p>You can still filter by text, type and dates. Retry to load accounts, categories or tags.</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={retryOptions}>
            Retry options
          </Button>
        </Alert>
      ) : null}

      {reversal !== null ? (
        <Alert variant="success" title="Transaction reversed">
          <p>
            The reversal was posted with effective date {formatDate(reversal.date, dateFormat)}.
          </p>
          <p className="mt-1">
            <Link
              to={`/history?transaction=${encodeURIComponent(reversal.id)}`}
              className={LINK_CLASSES}
            >
              View reversal {shortId(reversal.id)}
            </Link>
          </p>
        </Alert>
      ) : null}

      <section aria-labelledby="history-results-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="history-results-heading" className="text-lg font-semibold">
            Results
          </h2>
          {data !== undefined && queryError === null ? (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Page {cursors.length}
            </p>
          ) : null}
        </div>

        {pageError !== null ? (
          <Alert variant="error" title="History reset to the newest entries">
            <p>That page link is no longer valid. Showing the newest entries instead.</p>
          </Alert>
        ) : null}

        {hasServerErrors ? (
          <Alert variant="error" title="Check the filters">
            <p>{apiErrorMessage(queryError)}</p>
          </Alert>
        ) : null}

        {historyQuery.isPending || resettingCursor ? (
          <LoadingState label="Loading history…" />
        ) : null}

        {showErrorState ? (
          <ErrorState
            error={queryError}
            title="Could not load history"
            onRetry={() => void historyQuery.refetch()}
          />
        ) : null}

        {data !== undefined && queryError === null ? (
          data.items.length === 0 ? (
            <EmptyState
              title="No transactions match these filters"
              description="Adjust or reset the filters to see more of your posted history."
            />
          ) : (
            <>
              <ul aria-label="Transactions" className="space-y-3">
                {data.items.map((transaction) => (
                  <HistoryRow
                    key={transaction.id}
                    transaction={transaction}
                    dateFormat={dateFormat}
                    numberFormat={numberFormat}
                    accounts={accountsById}
                    categories={categoriesById}
                    tags={tagsById}
                    decimalPlacesFor={decimalFor}
                    onReverse={openReverse}
                  />
                ))}
              </ul>
              {cursors.length > 1 || data.nextCursor !== null ? (
                <nav aria-label="History pages" className="flex flex-wrap items-center gap-2">
                  {cursors.length > 1 ? (
                    <Button variant="secondary" size="sm" onClick={handleNewer}>
                      Newer
                    </Button>
                  ) : null}
                  {data.nextCursor !== null ? (
                    <Button variant="secondary" size="sm" onClick={handleNext}>
                      Next
                    </Button>
                  ) : null}
                </nav>
              ) : null}
            </>
          )
        ) : null}
      </section>

      <ReverseDialog
        key={reverseAttempt?.key ?? 'closed'}
        transaction={reverseAttempt?.transaction ?? null}
        idempotencyKey={reverseAttempt?.key ?? ''}
        dateFormat={dateFormat}
        onClose={() => setReverseAttempt(null)}
        onReversed={handleReversed}
        onConflict={handleReverseConflict}
      />
    </section>
  );
}
