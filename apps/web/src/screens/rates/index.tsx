import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
} from '../../components';
import { apiDeleteIdempotent, newIdempotencyKey } from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import { useCurrencies } from '../../lib/meta';
import { useSession } from '../../lib/session-context';
import type { DateFormat } from '../../lib/types';
import type { Rate } from '../../lib/ledger-types';
import { RATES_QUERY_KEY, useManualRates } from './rates-api';
import { RateFormDialog } from './RateFormDialog';
import { ConfirmDialog } from './ConfirmDialog';
import {
  groupRatesByPair,
  isRetryableWithSameKey,
  pairLabel,
} from './rate-payload';

type DialogState =
  | { readonly kind: 'create' }
  | { readonly kind: 'delete'; readonly rate: Rate }
  | null;

const DEFAULT_DATE_FORMAT: DateFormat = 'YYYY-MM-DD';

// Manual rates screen (#/rates): lists the user's own manual exchange rates grouped by
// currency pair (groups sorted alphabetically by base then quote; rows within a pair sorted
// by rate date descending), adds a rate, and deletes one. Manual rates are private estimates
// that win same-date ties over fetched rates and never modify posted amounts (PRD FX-6).
export default function RatesScreen() {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const currenciesQuery = useCurrencies();
  const ratesQuery = useManualRates();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const actionKeyRef = useRef<string | null>(null);

  const dateFormat = user?.preferences.dateFormat ?? DEFAULT_DATE_FORMAT;
  const defaultBase = user?.reportingCurrency ?? 'LKR';
  const currencyItems = currenciesQuery.data?.items ?? [];

  const createOpen = dialog?.kind === 'create';
  const deleteTarget = dialog?.kind === 'delete' ? dialog.rate : null;

  function openDialog(next: Exclude<DialogState, null>): void {
    actionKeyRef.current = null;
    setNotice(null);
    setDialog(next);
  }

  function closeDialog(): void {
    setDialog(null);
  }

  function invalidateRates(): void {
    void queryClient.invalidateQueries({ queryKey: RATES_QUERY_KEY });
  }

  function handleSaved(saved: Rate): void {
    setDialog(null);
    setNotice(`Manual rate added: ${pairLabel(saved.base, saved.quote)} on ${saved.date}.`);
    invalidateRates();
  }

  function confirmKey(): string {
    const key = actionKeyRef.current ?? newIdempotencyKey();
    actionKeyRef.current = key;
    return key;
  }

  function releaseKeyOnFailure(error: unknown): void {
    if (!isRetryableWithSameKey(error)) actionKeyRef.current = null;
  }

  async function deleteRate(rate: Rate): Promise<void> {
    const key = confirmKey();
    try {
      await apiDeleteIdempotent<void>(`/rates/manual/${encodeURIComponent(rate.id)}`, {
        idempotencyKey: key,
      });
    } catch (error) {
      releaseKeyOnFailure(error);
      throw error;
    }
    actionKeyRef.current = null;
    setDialog(null);
    setNotice(`Manual rate deleted: ${pairLabel(rate.base, rate.quote)} on ${rate.date}.`);
    invalidateRates();
  }

  const heading = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 id="rates-heading" className="text-2xl font-semibold tracking-tight">
          Manual rates
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Your own exchange rates for converting between currencies on a date.
        </p>
      </div>
      <Button
        onClick={() => {
          openDialog({ kind: 'create' });
        }}
      >
        Add rate
      </Button>
    </div>
  );

  const loading = ratesQuery.isPending || currenciesQuery.isPending;
  const loadError = ratesQuery.error ?? currenciesQuery.error ?? null;

  let content: React.ReactNode;
  if (loading) {
    content = <LoadingState label="Loading manual rates…" />;
  } else if (
    loadError !== null &&
    (ratesQuery.data === undefined || currenciesQuery.data === undefined)
  ) {
    content = (
      <ErrorState
        error={loadError}
        title="Could not load manual rates"
        onRetry={() => {
          if (ratesQuery.isError) void ratesQuery.refetch();
          if (currenciesQuery.isError) void currenciesQuery.refetch();
        }}
      />
    );
  } else {
    const items = ratesQuery.data?.items ?? [];
    if (items.length === 0) {
      content = (
        <EmptyState
          title="No manual rates yet"
          description="Add a manual rate when you need a private estimate for a currency pair and date."
          action={
            <Button
              onClick={() => {
                openDialog({ kind: 'create' });
              }}
            >
              Add your first rate
            </Button>
          }
        />
      );
    } else {
      const groups = groupRatesByPair(items);
      content = (
        <div className="space-y-4">
          {ratesQuery.isError ? (
            <Alert variant="error" title="Could not refresh manual rates">
              <p>The list below may be out of date.</p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                onClick={() => {
                  void ratesQuery.refetch();
                }}
              >
                Try again
              </Button>
            </Alert>
          ) : null}
          <div className="space-y-5">
            {groups.map((group) => {
              const groupHeadingId = `rates-${group.key.replace(/[^A-Za-z0-9]/g, '-')}-heading`;
              return (
                <section key={group.key} aria-labelledby={groupHeadingId} className="space-y-2">
                  <h2 id={groupHeadingId} className="text-lg font-semibold">
                    {pairLabel(group.base, group.quote)} ({group.rows.length})
                  </h2>
                  <ul className="space-y-2">
                    {group.rows.map((rate) => (
                      <li
                        key={rate.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="space-y-1">
                          <p className="text-sm text-slate-700 dark:text-slate-300">
                            Rate:{' '}
                            <strong className="tabular-nums text-slate-900 dark:text-slate-100">
                              {rate.rate}
                            </strong>
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-400">
                            Rate date: {formatDate(rate.date, dateFormat)} · Private manual
                            estimate
                          </p>
                        </div>
                        <Button
                          variant="danger"
                          size="sm"
                          aria-label={`Delete ${group.base} to ${group.quote} rate for ${rate.date}`}
                          onClick={() => {
                            openDialog({ kind: 'delete', rate });
                          }}
                        >
                          Delete
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </div>
      );
    }
  }

  return (
    <section aria-labelledby="rates-heading" className="space-y-5">
      {heading}

      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      <Alert variant="info" title="About manual rates">
        <p>
          Manual rates are private estimates for your account only. For the same currency pair
          and date, your manual rate takes priority over a fetched rate. Manual rates never
          change posted amounts.
        </p>
        <p className="mt-1">
          Adding and deleting manual rates share a limit of 60 changes per hour.
        </p>
      </Alert>

      {content}

      {createOpen && currenciesQuery.data !== undefined ? (
        <RateFormDialog
          currencies={currencyItems}
          defaultBase={defaultBase}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      ) : null}

      {deleteTarget !== null ? (
        <ConfirmDialog
          title="Delete manual rate?"
          description="Deleting a manual rate can’t be undone."
          confirmLabel="Delete rate"
          confirmVariant="danger"
          errorContext="delete"
          onCancel={closeDialog}
          onConfirm={() => deleteRate(deleteTarget)}
        >
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {pairLabel(deleteTarget.base, deleteTarget.quote)} · rate{' '}
            <strong className="tabular-nums">{deleteTarget.rate}</strong> ·{' '}
            {formatDate(deleteTarget.date, dateFormat)}
          </p>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            This removes your private estimate only. Posted amounts are not changed.
          </p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
