// Drafts screen (#/drafts): list unexpired drafts with cursor pagination, show 90-day idle
// expiry from updatedAt (expiresAt), and let the user edit (PUT), discard (DELETE) or post
// (POST /transaction-drafts/{id}/post) each draft. Editing reuses the entry form and restores
// every saved field. Expired drafts are never listed by the API; a 404 on any read/write is
// treated as "gone" with a clear message.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Link } from '../../components/Router';
import { EmptyState, ErrorState, LoadingState } from '../../components/States';
import {
  apiDeleteIdempotent,
  apiGet,
  apiPostIdempotent,
  isApiError,
} from '../../lib/api-client';
import { useSession } from '../../lib/session-context';
import type {
  DraftDto,
  DraftListDto,
  TransactionDto,
  WarningCode,
} from '../../lib/ledger-types';
import { WARNING_MESSAGES } from '../entry/entry-constants';
import { presentError } from '../entry/error-copy';
import { EntryForm } from '../entry/entry-form';
import {
  draftLabel,
  formatExpiryDate,
  isDraftExpired,
  isExpiringSoon,
  prefillFromDraft,
  summarizeDraft,
} from '../entry/form-values';
import {
  claimSubmissionKey,
  submissionSignature,
  type SubmissionKey,
} from '../entry/idempotency';

const PAGE_SIZE = 20;

type DraftAction = 'post' | 'discard';

interface ItemError {
  readonly action: DraftAction;
  readonly error: unknown;
}

interface Feedback {
  readonly variant: 'success' | 'warning' | 'error' | 'info';
  readonly title: string;
  readonly message: string;
  readonly warnings?: readonly WarningCode[] | undefined;
  readonly transactionId?: string | undefined;
  readonly requestId?: string | null | undefined;
}

const PRIMARY_LINK_CLASSES =
  'inline-flex items-center justify-center rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:bg-emerald-700 dark:hover:bg-emerald-600';

const INLINE_LINK_CLASSES =
  'font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400';

export default function DraftsScreen() {
  const session = useSession();
  const user = session.user;
  const timeZone = user?.timeZone ?? 'UTC';
  const dateFormat = user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const numberFormat = user?.preferences.numberFormat ?? '1,234.56';

  const [items, setItems] = useState<readonly DraftDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [editingDraft, setEditingDraft] = useState<DraftDto | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [itemErrors, setItemErrors] = useState<Readonly<Record<string, ItemError>>>({});
  const [busy, setBusy] = useState<{ readonly id: string; readonly action: DraftAction } | null>(
    null,
  );
  const [discardTarget, setDiscardTarget] = useState<DraftDto | null>(null);
  const submissionRef = useRef<SubmissionKey | null>(null);

  const loadFirst = useCallback(async () => {
    setStatus('loading');
    setLoadError(null);
    setMoreError(null);
    try {
      const result = await apiGet<DraftListDto>('/transaction-drafts', {
        query: { limit: PAGE_SIZE },
      });
      const now = Date.now();
      setItems(result.items.filter((draft) => !isDraftExpired(draft.expiresAt, now)));
      setNextCursor(result.nextCursor);
      setStatus('ready');
    } catch (error) {
      setLoadError(error);
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  function clearItemError(id: string): void {
    setItemErrors((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function handleIdempotencyReset(error: unknown): void {
    if (isApiError(error) && error.code === 'IDEMPOTENCY_KEY_REUSED') {
      submissionRef.current = null;
    }
  }

  async function loadMore(): Promise<void> {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const result = await apiGet<DraftListDto>('/transaction-drafts', {
        query: { limit: PAGE_SIZE, cursor: nextCursor },
      });
      const now = Date.now();
      const fresh = result.items.filter((draft) => !isDraftExpired(draft.expiresAt, now));
      setItems((previous) => {
        const seen = new Set(previous.map((draft) => draft.id));
        return [...previous, ...fresh.filter((draft) => !seen.has(draft.id))];
      });
      setNextCursor(result.nextCursor);
    } catch (error) {
      setMoreError(error);
    } finally {
      setLoadingMore(false);
    }
  }

  async function handlePost(draft: DraftDto): Promise<void> {
    if (busy !== null) return;
    const path = `/transaction-drafts/${draft.id}/post`;
    const signature = submissionSignature('draft-post', path, undefined);
    const claim = claimSubmissionKey(submissionRef.current, signature);
    submissionRef.current = claim.state;
    setBusy({ id: draft.id, action: 'post' });
    setFeedback(null);
    clearItemError(draft.id);
    try {
      const result = await apiPostIdempotent<TransactionDto>(path, undefined, claim.options);
      submissionRef.current = null;
      setItems((previous) => previous.filter((item) => item.id !== draft.id));
      setFeedback({
        variant: 'success',
        title: 'Draft posted',
        message: `Transaction ID: ${result.data.id}`,
        warnings: result.data.warnings,
        transactionId: result.data.id,
      });
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        submissionRef.current = null;
        setItems((previous) => previous.filter((item) => item.id !== draft.id));
        setFeedback({
          variant: 'warning',
          title: 'Draft no longer available',
          message:
            'This draft has expired or was already posted or discarded. It has been removed from the list.',
        });
      } else {
        handleIdempotencyReset(error);
        setItemErrors((previous) => ({
          ...previous,
          [draft.id]: { action: 'post', error },
        }));
      }
    } finally {
      setBusy(null);
    }
  }

  async function confirmDiscard(): Promise<void> {
    const draft = discardTarget;
    if (draft === null || busy !== null) return;
    const path = `/transaction-drafts/${draft.id}`;
    const signature = submissionSignature('draft-delete', path, undefined);
    const claim = claimSubmissionKey(submissionRef.current, signature);
    submissionRef.current = claim.state;
    setBusy({ id: draft.id, action: 'discard' });
    setDiscardTarget(null);
    setFeedback(null);
    clearItemError(draft.id);
    try {
      await apiDeleteIdempotent(path, claim.options);
      submissionRef.current = null;
      setItems((previous) => previous.filter((item) => item.id !== draft.id));
      setFeedback({
        variant: 'success',
        title: 'Draft discarded',
        message: 'The saved draft was removed. Nothing was posted to your ledger.',
      });
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        submissionRef.current = null;
        setItems((previous) => previous.filter((item) => item.id !== draft.id));
        setFeedback({
          variant: 'warning',
          title: 'Draft already gone',
          message:
            'This draft had already expired or been removed. It has been removed from the list.',
        });
      } else {
        handleIdempotencyReset(error);
        setItemErrors((previous) => ({
          ...previous,
          [draft.id]: { action: 'discard', error },
        }));
      }
    } finally {
      setBusy(null);
    }
  }

  function handleDraftSaved(updated: DraftDto): void {
    setItems((previous) => {
      const next = previous.map((item) => (item.id === updated.id ? updated : item));
      next.sort((a, b) => {
        if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1;
        return a.updatedAt < b.updatedAt ? 1 : -1;
      });
      return next;
    });
    setEditingDraft(null);
    clearItemError(updated.id);
    setFeedback({
      variant: 'success',
      title: 'Draft saved',
      message: `Changes saved. Expires ${formatExpiryDate(
        updated.expiresAt,
        timeZone,
        dateFormat,
      )} (90 days after the last edit).`,
    });
  }

  if (editingDraft !== null) {
    return (
      <section aria-labelledby="drafts-heading" className="space-y-4">
        <h1 id="drafts-heading" className="text-2xl font-semibold tracking-tight">
          Drafts
        </h1>
        <h2 className="text-xl font-semibold tracking-tight">Edit draft</h2>
        <EntryForm
          key={editingDraft.id}
          mode="draft-edit"
          draftId={editingDraft.id}
          initialValues={prefillFromDraft(editingDraft.data)}
          onDraftSaved={handleDraftSaved}
          onCancelDraftEdit={() => {
            setEditingDraft(null);
            void loadFirst();
          }}
        />
      </section>
    );
  }

  function renderFeedback(entry: Feedback): ReactNode {
    return (
      <Alert variant={entry.variant} title={entry.title}>
        <p>{entry.message}</p>
        {entry.warnings !== undefined && entry.warnings.length > 0 ? (
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {entry.warnings.map((warning) => (
              <li key={warning}>{WARNING_MESSAGES[warning]}</li>
            ))}
          </ul>
        ) : null}
        {entry.transactionId !== undefined ? (
          <p className="mt-1">
            <Link to="/history" className={INLINE_LINK_CLASSES}>
              View history
            </Link>
          </p>
        ) : null}
        {entry.requestId !== undefined && entry.requestId !== null ? (
          <p className="mt-1 text-xs opacity-80">Reference: {entry.requestId}</p>
        ) : null}
      </Alert>
    );
  }

  function renderItemError(entry: ItemError): ReactNode {
    const info = presentError(entry.error, { includeFieldDetails: entry.action === 'post' });
    const verb = entry.action === 'post' ? 'post' : 'discard';
    return (
      <Alert variant="error" title={`Could not ${verb} draft — the draft was kept`}>
        <p>{info.message}</p>
        {info.details.length > 0 ? (
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {info.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        ) : null}
        <p className="mt-1">The draft was kept in your list.</p>
        {info.requestId !== null ? (
          <p className="mt-1 text-xs opacity-80">Reference: {info.requestId}</p>
        ) : null}
      </Alert>
    );
  }

  return (
    <section aria-labelledby="drafts-heading" className="space-y-4">
      <h1 id="drafts-heading" className="text-2xl font-semibold tracking-tight">
        Drafts
      </h1>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        Drafts are kept for 90 days after the last edit. Posting a draft creates the entry in one
        step and removes the draft.
      </p>

      {feedback !== null ? renderFeedback(feedback) : null}

      {status === 'loading' ? (
        <LoadingState label="Loading drafts…" />
      ) : status === 'error' ? (
        <ErrorState
          error={loadError}
          title="Could not load drafts"
          onRetry={() => void loadFirst()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="No saved drafts"
          description="Drafts you save from New entry appear here until you post or discard them, or until 90 days pass without an edit."
          action={
            <Link to="/entry" className={PRIMARY_LINK_CLASSES}>
              New entry
            </Link>
          }
        />
      ) : (
        <>
          <ul className="space-y-3" aria-label="Saved drafts">
            {items.map((draft) => {
              const summary = summarizeDraft(draft.data, { dateFormat, numberFormat });
              const label = draftLabel(draft);
              const now = Date.now();
              const expiringSoon = isExpiringSoon(draft.expiresAt, now);
              const expiryText = formatExpiryDate(draft.expiresAt, timeZone, dateFormat);
              const itemError = itemErrors[draft.id];
              return (
                <li
                  key={draft.id}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        {summary.typeLabel}
                        {summary.payee !== null ? ` — ${summary.payee}` : ''}
                      </p>
                      <p className="text-sm text-slate-700 dark:text-slate-300">
                        {summary.dateText} · {summary.amountText}
                      </p>
                      <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
                        <span>Expires {expiryText}</span>
                        {expiringSoon ? (
                          <span className="rounded-full border border-amber-400 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100">
                            Expiring soon
                          </span>
                        ) : null}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy !== null}
                        aria-label={`Edit draft ${label}`}
                        onClick={() => {
                          setFeedback(null);
                          setEditingDraft(draft);
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        loading={busy?.id === draft.id && busy.action === 'post'}
                        disabled={busy !== null}
                        aria-label={`Post draft ${label}`}
                        onClick={() => void handlePost(draft)}
                      >
                        Post
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        loading={busy?.id === draft.id && busy.action === 'discard'}
                        disabled={busy !== null}
                        aria-label={`Discard draft ${label}`}
                        onClick={() => setDiscardTarget(draft)}
                      >
                        Discard
                      </Button>
                    </div>
                  </div>
                  {itemError !== undefined ? renderItemError(itemError) : null}
                </li>
              );
            })}
          </ul>
          {moreError !== null ? (
            <ErrorState
              error={moreError}
              title="Could not load more drafts"
              onRetry={() => void loadMore()}
            />
          ) : null}
          {nextCursor !== null ? (
            <Button variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>
              Load more drafts
            </Button>
          ) : null}
        </>
      )}

      <Dialog
        open={discardTarget !== null}
        onClose={() => {
          if (busy === null) setDiscardTarget(null);
        }}
        title="Discard this draft?"
        description={
          discardTarget === null
            ? undefined
            : `This permanently removes the saved draft${draftLabel(discardTarget) === '' ? '' : ` (${draftLabel(discardTarget)})`}. It cannot be undone.`
        }
        footer={
          <>
            <Button
              variant="secondary"
              disabled={busy !== null}
              onClick={() => setDiscardTarget(null)}
            >
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirmDiscard()}>
              Discard
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Nothing is posted to your ledger. If you want to keep the draft, choose Cancel.
        </p>
      </Dialog>
    </section>
  );
}
