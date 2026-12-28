import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { EmptyState, ErrorState, LoadingState } from '../../../components/States';
import { apiErrorRequestId } from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import type { DateFormat, Device } from '../../../lib/types';
import {
  TRUSTED_DEVICES_QUERY_KEY,
  fetchTrustedDevices,
  revokeTrustedDevice,
} from './security-api';
import { formatTimestamp, securityErrorMessage } from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

// Trusted devices (GET/DELETE /trusted-devices). Until device trust lands in M6 the list is
// empty, so the honest empty state explains that remembering a device is not available yet
// rather than showing fake devices. Any real device returned by the API can be revoked.
export function TrustedDevicesSection() {
  const session = useSession();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: TRUSTED_DEVICES_QUERY_KEY,
    queryFn: fetchTrustedDevices,
  });
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dateFormat: DateFormat = session.user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const timeZone = session.user?.timeZone ?? 'UTC';

  async function handleRevoke(device: Device): Promise<void> {
    if (revokingId !== null) return;
    setError(null);
    setNotice(null);
    setRevokingId(device.id);
    try {
      await revokeTrustedDevice(device.id);
      setNotice(`Trusted device revoked: ${device.name}.`);
      await queryClient.invalidateQueries({ queryKey: TRUSTED_DEVICES_QUERY_KEY });
    } catch (caught) {
      setError(caught);
    } finally {
      setRevokingId(null);
    }
  }

  const requestId = apiErrorRequestId(error);

  return (
    <section aria-labelledby="security-devices-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-devices-heading" className="text-lg font-semibold">
          Trusted devices
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          A trusted device can request a password reset after a 48-hour wait. Each device lasts 90
          days unused unless revoked here.
        </p>
      </div>

      {error !== null ? (
        <Alert variant="error" title="Could not revoke trusted device">
          <p>{securityErrorMessage(error, 'Could not revoke the trusted device. Please try again.')}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {query.isPending ? (
        <LoadingState label="Loading trusted devices…" />
      ) : query.isError && query.data === undefined ? (
        <ErrorState
          error={query.error}
          title="Could not load trusted devices"
          onRetry={() => void query.refetch()}
        />
      ) : (query.data?.items.length ?? 0) === 0 ? (
        <EmptyState
          title="No trusted devices yet"
          description="Remembering a device is not available yet. Devices you choose to trust in a later update will appear here and can be revoked."
        />
      ) : (
        <ul aria-label="Trusted devices" className="space-y-3">
          {(query.data?.items ?? []).map((device) => {
            const cardTitleId = `device-${device.id}-title`;
            return (
              <li key={device.id}>
                <article
                  aria-labelledby={cardTitleId}
                  className="rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 id={cardTitleId} className="text-sm font-semibold break-words">
                          {device.name}
                        </h3>
                        {device.current ? (
                          <span className="inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100">
                            Current device
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                        {device.platform} · Last used{' '}
                        {formatTimestamp(device.lastUsedAt, dateFormat, timeZone)} · Expires{' '}
                        {formatTimestamp(device.expiresAt, dateFormat, timeZone)}
                      </p>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={`Revoke trusted device ${device.name}`}
                      loading={revokingId === device.id}
                      disabled={revokingId !== null && revokingId !== device.id}
                      onClick={() => void handleRevoke(device)}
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
