import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { ErrorState, LoadingState } from '../../../components/States';
import { TextField } from '../../../components/TextField';
import { apiErrorRequestId, isApiError } from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import type { DateFormat, DeviceReset } from '../../../lib/types';
import { validateNewPassword } from '../../../lib/validation';
import { RecoveryCodesPanel } from '../../auth/RecoveryCodesPanel';
import { ReauthDialog } from './ReauthDialog';
import {
  DEVICE_RESET_QUERY_KEY,
  TRUSTED_DEVICES_QUERY_KEY,
  cancelDeviceReset,
  completeDeviceReset,
  fetchDeviceReset,
  fetchTrustedDevices,
  requestDeviceReset,
} from './security-api';
import {
  DEVICE_TRUST_REQUIRED_MESSAGE,
  describeRemaining,
  deviceResetCancelError,
  deviceResetCompleteError,
  deviceResetRequestError,
  formatTimestamp,
} from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

type ResetStatusData =
  | { readonly kind: 'reset'; readonly reset: DeviceReset }
  | { readonly kind: 'none' }
  | { readonly kind: 'no-device' };

const STATUS_LABELS: Readonly<Record<DeviceReset['status'], string>> = {
  PENDING: 'Pending',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};

async function fetchResetStatus(): Promise<ResetStatusData> {
  try {
    return { kind: 'reset', reset: await fetchDeviceReset() };
  } catch (error) {
    if (isApiError(error) && error.status === 404) return { kind: 'none' };
    if (isApiError(error) && error.status === 401) return { kind: 'no-device' };
    throw error;
  }
}

interface CompleteFieldErrors {
  newPassword?: string;
  confirmPassword?: string;
}

// Trusted-device password reset: status (GET /auth/device-reset), request from a trusted
// device (POST /auth/device-reset), cancel from an older reauthenticated session
// (DELETE /device-reset) and completion from the requesting device after the 48-hour wait
// (POST /auth/device-reset/complete). Device-auth calls suppress global session events so a
// missing device cookie shows "device trust required" instead of signing the user out.
export function DeviceResetSection() {
  const session = useSession();
  const queryClient = useQueryClient();
  const username = session.user?.username ?? '';

  const dateFormat: DateFormat = session.user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const timeZone = session.user?.timeZone ?? 'UTC';

  const statusQuery = useQuery({
    queryKey: DEVICE_RESET_QUERY_KEY,
    queryFn: fetchResetStatus,
  });
  // Same query key as TrustedDevicesSection: shares the cached list to know whether this
  // browser holds a current trusted-device cookie (current: true).
  const devicesQuery = useQuery({
    queryKey: TRUSTED_DEVICES_QUERY_KEY,
    queryFn: fetchTrustedDevices,
  });
  const hasCurrentDevice = devicesQuery.data?.items.some((device) => device.current) ?? false;

  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>(null);
  const [cancelReauthOpen, setCancelReauthOpen] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [completeErrors, setCompleteErrors] = useState<CompleteFieldErrors>({});
  const [completing, setCompleting] = useState(false);
  const [formError, setFormError] = useState<unknown>(null);
  const [codes, setCodes] = useState<readonly string[] | null>(null);

  const statusData = statusQuery.data;
  const reset = statusData?.kind === 'reset' ? statusData.reset : null;
  const showTrustRequired =
    statusData?.kind === 'no-device' ||
    (!devicesQuery.isPending && devicesQuery.data !== undefined && !hasCurrentDevice);
  const canRequest =
    hasCurrentDevice &&
    statusData !== undefined &&
    statusData.kind !== 'no-device' &&
    (statusData.kind === 'none' || statusData.reset.status !== 'PENDING');

  const resetInfoForError =
    reset !== null
      ? {
          effectiveAt: reset.effectiveAt,
          effectiveAtLabel: formatTimestamp(reset.effectiveAt, dateFormat, timeZone),
        }
      : null;

  async function handleRequest(): Promise<void> {
    if (requesting) return;
    setRequestError(null);
    setCancelError(null);
    setNotice(null);
    setRequesting(true);
    try {
      const created = await requestDeviceReset();
      setNotice(
        `Password reset requested. It becomes effective at ${formatTimestamp(
          created.effectiveAt,
          dateFormat,
          timeZone,
        )}.`,
      );
      queryClient.setQueryData<ResetStatusData>(DEVICE_RESET_QUERY_KEY, {
        kind: 'reset',
        reset: created,
      });
      void session.refresh();
    } catch (caught) {
      setRequestError(caught);
    } finally {
      setRequesting(false);
    }
  }

  async function performCancel(): Promise<void> {
    if (cancelling) return;
    setCancelError(null);
    setRequestError(null);
    setNotice(null);
    setCancelling(true);
    try {
      await cancelDeviceReset();
      setNotice('Pending password reset cancelled.');
      const current = queryClient.getQueryData<ResetStatusData>(DEVICE_RESET_QUERY_KEY);
      if (current?.kind === 'reset') {
        queryClient.setQueryData<ResetStatusData>(DEVICE_RESET_QUERY_KEY, {
          kind: 'reset',
          reset: { ...current.reset, status: 'CANCELLED' },
        });
      }
      void session.refresh();
    } catch (caught) {
      if (isApiError(caught) && caught.code === 'REAUTH_REQUIRED') {
        setCancelReauthOpen(true);
      } else {
        setCancelError(caught);
      }
    } finally {
      setCancelling(false);
    }
  }

  function clearCompleteError(field: keyof CompleteFieldErrors): void {
    setCompleteErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  async function handleComplete(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (completing) return;
    setFormError(null);
    const nextErrors: CompleteFieldErrors = {};
    const passwordCheck = validateNewPassword(newPassword, username);
    if (!passwordCheck.ok) nextErrors.newPassword = passwordCheck.message;
    if (confirmPassword === '') nextErrors.confirmPassword = 'This field is required.';
    else if (confirmPassword !== newPassword) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }
    setCompleteErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setCompleting(true);
    try {
      const result = await completeDeviceReset({ newPassword });
      setNewPassword('');
      setConfirmPassword('');
      setCompleteErrors({});
      if (reset !== null) {
        queryClient.setQueryData<ResetStatusData>(DEVICE_RESET_QUERY_KEY, {
          kind: 'reset',
          reset: { ...reset, status: 'COMPLETED' },
        });
      }
      setCodes(result.recoveryCodes);
    } catch (caught) {
      if (isApiError(caught) && caught.code === 'VALIDATION_FAILED' && caught.fields.length > 0) {
        const mapped: CompleteFieldErrors = {};
        for (const field of caught.fields) {
          if (field.path === 'newPassword' && mapped.newPassword === undefined) {
            mapped.newPassword = field.message;
          } else if (field.path === 'newPassword') {
            continue;
          } else {
            setFormError(caught);
          }
        }
        setCompleteErrors(mapped);
        if (Object.keys(mapped).length === 0) setFormError(caught);
      } else {
        setFormError(caught);
      }
    } finally {
      setCompleting(false);
    }
  }

  const requestId = apiErrorRequestId(requestError);
  const cancelRequestId = apiErrorRequestId(cancelError);
  const completeRequestId = apiErrorRequestId(formError);

  return (
    <section aria-labelledby="security-device-reset-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-device-reset-heading" className="text-lg font-semibold">
          Password reset from a trusted device
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          A trusted device can request a password reset. It becomes effective 48 hours after the
          request and expires 7 days later. While a request is pending, every signed-in session
          shows a warning banner. Signing in with your password, using a recovery code, or
          cancelling from a session created before the request stops it.
        </p>
      </div>

      {requestError !== null ? (
        <Alert variant="error" title="Could not request a password reset">
          <p>{deviceResetRequestError(requestError)}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      {cancelError !== null ? (
        <Alert variant="error" title="Could not cancel the pending reset">
          <p>{deviceResetCancelError(cancelError)}</p>
          {cancelRequestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {cancelRequestId}</p>
          ) : null}
        </Alert>
      ) : null}
      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {showTrustRequired ? (
        <Alert variant="info" title="Device trust required">
          <p>{DEVICE_TRUST_REQUIRED_MESSAGE}</p>
        </Alert>
      ) : null}

      {statusQuery.isPending ? (
        <LoadingState label="Loading reset status…" />
      ) : statusQuery.isError ? (
        <ErrorState
          error={statusQuery.error}
          title="Could not load reset status"
          onRetry={() => void statusQuery.refetch()}
        />
      ) : statusData === undefined ? null : statusData.kind === 'no-device' ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          This browser has no trusted-device cookie, so there is no reset status to show.
        </p>
      ) : statusData.kind === 'none' ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          No password reset has been requested from a trusted device.
        </p>
      ) : (
        <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <dl className="grid gap-2 text-sm sm:grid-cols-[minmax(0,12rem)_1fr]">
            <dt className="text-slate-600 dark:text-slate-400">Status</dt>
            <dd className="font-medium">{STATUS_LABELS[statusData.reset.status]}</dd>
            <dt className="text-slate-600 dark:text-slate-400">Requested at</dt>
            <dd>{formatTimestamp(statusData.reset.requestedAt, dateFormat, timeZone)}</dd>
            <dt className="text-slate-600 dark:text-slate-400">Effective at</dt>
            <dd>
              {formatTimestamp(statusData.reset.effectiveAt, dateFormat, timeZone)} (
              {describeRemaining(statusData.reset.effectiveAt)})
            </dd>
            <dt className="text-slate-600 dark:text-slate-400">Expires at</dt>
            <dd>{formatTimestamp(statusData.reset.expiresAt, dateFormat, timeZone)}</dd>
          </dl>
          {statusData.reset.status === 'PENDING' ? (
            <p className="text-sm text-slate-700 dark:text-slate-300">
              A reset request is pending. Signing in with your password, using a recovery code, or
              cancelling it from a session created before the request after re-entering your
              password will stop it.
            </p>
          ) : statusData.reset.status === 'EXPIRED' ? (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              This reset request expired without being completed. A trusted device can request a
              new one.
            </p>
          ) : statusData.reset.status === 'CANCELLED' ? (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              This reset request was cancelled and can no longer be completed.
            </p>
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              This reset request was completed. Sign in with the new password.
            </p>
          )}
        </div>
      )}

      {codes !== null ? (
        <RecoveryCodesPanel
          codes={codes}
          intro={
            <p>
              Your password was reset from the trusted device. Every session, trusted device and
              previous recovery code has been revoked. Save these 10 new one-time codes; they
              replace the old set and are stored nowhere else. Next, sign in with your new password.
            </p>
          }
          continueLabel="Continue to sign in"
          onContinue={() => {
            void session.signOut();
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              loading={requesting}
              disabled={!canRequest}
              onClick={() => void handleRequest()}
            >
              Request password reset
            </Button>
            {statusData?.kind === 'reset' && statusData.reset.status === 'PENDING' ? (
              <Button
                type="button"
                variant="danger"
                loading={cancelling}
                onClick={() => void performCancel()}
              >
                Cancel pending reset
              </Button>
            ) : null}
            {!canRequest && !showTrustRequired && statusData?.kind === 'reset' &&
            statusData.reset.status === 'PENDING' ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                A reset request is already pending.
              </p>
            ) : null}
          </div>
          {!canRequest && !showTrustRequired && statusData?.kind === 'none' ? (
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Waiting for trusted-device status…
            </p>
          ) : null}

          {reset !== null && reset.status === 'PENDING' ? (
            <form
              onSubmit={(event) => void handleComplete(event)}
              noValidate
              aria-label="Complete password reset"
              className="space-y-4 rounded-lg border border-slate-200 p-3 dark:border-slate-800"
            >
              <div>
                <h3 className="text-sm font-semibold">Complete the password reset</h3>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Only the trusted device that requested the reset can complete it, after{' '}
                  {formatTimestamp(reset.effectiveAt, dateFormat, timeZone)} and before{' '}
                  {formatTimestamp(reset.expiresAt, dateFormat, timeZone)}.
                </p>
              </div>
              {formError !== null ? (
                <Alert variant="error" title="Could not complete password reset">
                  <p>{deviceResetCompleteError(formError, resetInfoForError)}</p>
                  {completeRequestId !== null ? (
                    <p className="mt-1 text-xs opacity-80">Reference: {completeRequestId}</p>
                  ) : null}
                </Alert>
              ) : null}
              <TextField
                label="New password for device reset"
                name="resetNewPassword"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => {
                  setNewPassword(event.target.value);
                  clearCompleteError('newPassword');
                  setFormError(null);
                }}
                hint="15–64 characters. Spaces and passphrases are welcome; it must not contain your username."
                error={completeErrors.newPassword ?? null}
                disabled={completing}
                required
              />
              <TextField
                label="Confirm new password for device reset"
                name="resetConfirmPassword"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  clearCompleteError('confirmPassword');
                  setFormError(null);
                }}
                error={completeErrors.confirmPassword ?? null}
                disabled={completing}
                required
              />
              <Button type="submit" loading={completing}>
                Set new password
              </Button>
            </form>
          ) : null}
        </>
      )}

      <ReauthDialog
        open={cancelReauthOpen}
        title="Confirm your password to cancel the reset"
        description="Cancelling a pending reset needs a recent password entry. Re-enter your current password to continue."
        confirmLabel="Confirm and cancel reset"
        onCancel={() => setCancelReauthOpen(false)}
        onReauthenticated={async () => {
          setCancelReauthOpen(false);
          await performCancel();
        }}
      />
    </section>
  );
}
