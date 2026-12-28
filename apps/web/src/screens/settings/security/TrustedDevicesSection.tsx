import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../../../components/States';
import { TextField } from '../../../components/TextField';
import { apiErrorRequestId, isApiError } from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import type { DateFormat, Device, DeviceCreate } from '../../../lib/types';
import { ReauthDialog } from './ReauthDialog';
import {
  DEVICE_RESET_QUERY_KEY,
  TRUSTED_DEVICES_QUERY_KEY,
  createTrustedDevice,
  fetchTrustedDevices,
  revokeTrustedDevice,
} from './security-api';
import {
  currentPlatform,
  formatTimestamp,
  trustedDeviceCreateError,
  trustedDeviceRevokeError,
} from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

interface CreateFieldErrors {
  name?: string;
  platform?: string;
}

// Trusted devices (GET/POST/DELETE /trusted-devices). Lists active remembered devices with the
// current marker, last-used and expiry times; revoking asks for confirmation in the shared
// ConfirmDialog. "Remember this device" creates a device token (httpOnly __Host-seer_device
// cookie set by the server) and gates on recent password entry: if the server answers
// REAUTH_REQUIRED, the ReauthDialog confirms the password and the create request is retried.
export function TrustedDevicesSection() {
  const session = useSession();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: TRUSTED_DEVICES_QUERY_KEY,
    queryFn: fetchTrustedDevices,
  });
  const [revokeTarget, setRevokeTarget] = useState<Device | null>(null);

  const [name, setName] = useState('');
  const [platform, setPlatform] = useState(() => currentPlatform());
  const [errors, setErrors] = useState<CreateFieldErrors>({});
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [pendingCreate, setPendingCreate] = useState<DeviceCreate | null>(null);

  const dateFormat: DateFormat = session.user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const timeZone = session.user?.timeZone ?? 'UTC';

  function clearError(field: keyof CreateFieldErrors): void {
    setErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  async function submitCreate(payload: DeviceCreate): Promise<void> {
    if (creating) return;
    setCreateError(null);
    setNotice(null);
    setCreating(true);
    try {
      const device = await createTrustedDevice(payload);
      setPendingCreate(null);
      setName('');
      setPlatform(currentPlatform());
      setErrors({});
      setNotice(`Trusted device remembered: ${device.name}.`);
      await queryClient.invalidateQueries({ queryKey: TRUSTED_DEVICES_QUERY_KEY });
      // A new device cookie now exists (or replaced the previous one): re-read reset status.
      void queryClient.invalidateQueries({ queryKey: DEVICE_RESET_QUERY_KEY });
    } catch (error) {
      if (isApiError(error) && error.code === 'REAUTH_REQUIRED') {
        setPendingCreate(payload);
        setReauthOpen(true);
      } else if (isApiError(error) && error.code === 'VALIDATION_FAILED' && error.fields.length > 0) {
        const mapped: CreateFieldErrors = {};
        for (const field of error.fields) {
          if (field.path === 'name' && mapped.name === undefined) mapped.name = field.message;
          else if (field.path === 'platform' && mapped.platform === undefined) {
            mapped.platform = field.message;
          } else if (field.path !== 'name' && field.path !== 'platform') {
            setCreateError(error);
          }
        }
        setErrors(mapped);
        if (Object.keys(mapped).length === 0) setCreateError(error);
      } else {
        setCreateError(error);
      }
    } finally {
      setCreating(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (creating) return;
    const nextErrors: CreateFieldErrors = {};
    if (name === '') nextErrors.name = 'This field is required.';
    else if ([...name].length > 64) nextErrors.name = 'Device name must be 1-64 characters.';
    if (platform === '') nextErrors.platform = 'This field is required.';
    else if ([...platform].length > 100) {
      nextErrors.platform = 'Platform must be 1-100 characters.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    void submitCreate({ name, platform });
  }

  const createRequestId = apiErrorRequestId(createError);

  return (
    <section aria-labelledby="security-devices-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-devices-heading" className="text-lg font-semibold">
          Trusted devices
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          A trusted device can request a password reset after a 48-hour wait. Each device lasts 90
          days unused unless revoked here. Remembering a device requires your password to have been
          entered in the last 15 minutes.
        </p>
      </div>

      {createError !== null ? (
        <Alert variant="error" title="Could not remember this device">
          <p>{trustedDeviceCreateError(createError)}</p>
          {createRequestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {createRequestId}</p>
          ) : null}
        </Alert>
      ) : null}
      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      <form
        onSubmit={handleSubmit}
        noValidate
        aria-label="Remember this device"
        className="space-y-4 rounded-lg border border-slate-200 p-3 dark:border-slate-800"
      >
        <div>
          <h3 className="text-sm font-semibold">Remember this device</h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Name this browser so you can recognise it later. The platform is guessed from this
            browser and can be edited.
          </p>
        </div>
        <TextField
          label="Device name"
          name="deviceName"
          autoComplete="off"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            clearError('name');
            setCreateError(null);
          }}
          hint="1–64 characters, for example “Home laptop”."
          error={errors.name ?? null}
          disabled={creating}
          required
        />
        <TextField
          label="Platform"
          name="platform"
          autoComplete="off"
          value={platform}
          onChange={(event) => {
            setPlatform(event.target.value);
            clearError('platform');
            setCreateError(null);
          }}
          hint="1–100 characters. Prefilled from this browser; edit it if needed."
          error={errors.platform ?? null}
          disabled={creating}
          required
        />
        <Button type="submit" loading={creating}>
          Remember this device
        </Button>
      </form>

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
          description="Use Remember this device above to trust this browser for password recovery."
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
                      onClick={() => {
                        setNotice(null);
                        setRevokeTarget(device);
                      }}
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

      {revokeTarget !== null ? (
        <ConfirmDialog
          title="Revoke trusted device?"
          description={`Revoke “${revokeTarget.name}” (${revokeTarget.platform})? It will no longer be able to request or complete a password reset.`}
          confirmLabel="Revoke device"
          errorTitle="Could not revoke trusted device"
          onCancel={() => setRevokeTarget(null)}
          onConfirm={async () => {
            const revoked = revokeTarget;
            await revokeTrustedDevice(revoked.id);
            setRevokeTarget(null);
            setNotice(`Trusted device revoked: ${revoked.name}.`);
            await queryClient.invalidateQueries({ queryKey: TRUSTED_DEVICES_QUERY_KEY });
            if (revoked.current) {
              // The server cleared this browser's device cookie when the current device was revoked.
              void queryClient.invalidateQueries({ queryKey: DEVICE_RESET_QUERY_KEY });
            }
          }}
          renderError={(error) => (
            <Alert variant="error" title="Could not revoke trusted device">
              <p>{trustedDeviceRevokeError(error)}</p>
              {apiErrorRequestId(error) !== null ? (
                <p className="mt-1 text-xs opacity-80">
                  Reference: {apiErrorRequestId(error)}
                </p>
              ) : null}
            </Alert>
          )}
        />
      ) : null}

      <ReauthDialog
        open={reauthOpen}
        title="Confirm your password to remember this device"
        description="Remembering a device needs a recent password entry. Re-enter your current password to continue."
        confirmLabel="Confirm and remember"
        onCancel={() => {
          setReauthOpen(false);
          setPendingCreate(null);
        }}
        onReauthenticated={async () => {
          setReauthOpen(false);
          if (pendingCreate !== null) await submitCreate(pendingCreate);
        }}
      />
    </section>
  );
}
