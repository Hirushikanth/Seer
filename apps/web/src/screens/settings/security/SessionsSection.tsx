import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { EmptyState } from '../../../components/States';
import { ErrorState, LoadingState } from '../../../components/States';
import { apiErrorRequestId } from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import type { DateFormat } from '../../../lib/types';
import type { SessionItem } from '../../../lib/types';
import {
  SESSIONS_QUERY_KEY,
  fetchSessions,
  revokeSession,
} from './security-api';
import { formatTimestamp, securityErrorMessage, shortId } from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

// Active sessions (GET/DELETE /sessions). The current session is clearly marked; revoking it
// clears the session cookie server-side and signs out locally (session.signOut clears local
// state, cache and routes to sign-in).
export function SessionsSection() {
  const session = useSession();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: fetchSessions });
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dateFormat: DateFormat = session.user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const timeZone = session.user?.timeZone ?? 'UTC';

  async function handleRevoke(item: SessionItem): Promise<void> {
    if (revokingId !== null) return;
    setError(null);
    setNotice(null);
    setRevokingId(item.id);
    try {
      await revokeSession(item.id);
      if (item.current) {
        await session.signOut();
        return;
      }
      setNotice('Session revoked.');
      await queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
    } catch (caught) {
      setError(caught);
    } finally {
      setRevokingId(null);
    }
  }

  const requestId = apiErrorRequestId(error);

  return (
    <section aria-labelledby="security-sessions-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-sessions-heading" className="text-lg font-semibold">
          Active sessions
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Sessions expire after 7 days idle and 30 days total. Revoking a session signs that
          browser out immediately.
        </p>
      </div>

      {error !== null ? (
        <Alert variant="error" title="Could not revoke session">
          <p>{securityErrorMessage(error, 'Could not revoke the session. Please try again.')}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {query.isPending ? (
        <LoadingState label="Loading sessions…" />
      ) : query.isError && query.data === undefined ? (
        <ErrorState
          error={query.error}
          title="Could not load sessions"
          onRetry={() => void query.refetch()}
        />
      ) : (query.data?.items.length ?? 0) === 0 ? (
        <EmptyState
          title="No active sessions"
          description="Sessions appear here while you are signed in on a browser."
        />
      ) : (
        <ul aria-label="Active sessions" className="space-y-3">
          {(query.data?.items ?? []).map((item) => {
            const label = item.deviceName ?? (item.current ? 'This session' : 'Unnamed session');
            const cardTitleId = `session-${item.id}-title`;
            return (
              <li key={item.id}>
                <article
                  aria-labelledby={cardTitleId}
                  className="rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 id={cardTitleId} className="text-sm font-semibold break-words">
                          {label}
                        </h3>
                        {item.current ? (
                          <span className="inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100">
                            Current session
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                        Created {formatTimestamp(item.createdAt, dateFormat, timeZone)} · Last seen{' '}
                        {formatTimestamp(item.lastSeenAt, dateFormat, timeZone)}
                      </p>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={
                        item.current
                          ? 'Revoke current session'
                          : `Revoke session ${item.deviceName ?? shortId(item.id)}`
                      }
                      loading={revokingId === item.id}
                      disabled={revokingId !== null && revokingId !== item.id}
                      onClick={() => void handleRevoke(item)}
                    >
                      Revoke
                    </Button>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
