import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { TextField } from '../../../components/TextField';
import { apiErrorRequestId, isApiError } from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import type { DateFormat, Deletion, DeletionRequest } from '../../../lib/types';
import { validateSigninPassword } from '../../../lib/validation';
import { ReauthDialog } from './ReauthDialog';
import { requestProfileDeletion } from './security-api';
import {
  DELETION_CONFIRM_PHRASE,
  WRONG_CURRENT_PASSWORD_MESSAGE,
  deletionError,
  formatTimestamp,
} from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

interface DeletionFieldErrors {
  password?: string;
  confirm?: string;
}

// Close profile (POST /profile/deletion). Requires the current password, recent reauthentication
// and the exact phrase DELETE MY ACCOUNT. Success schedules deletion at now + 30 days, revokes
// every session, trusted device and recovery code server-side (both cookies cleared), and the
// user continues to the sign-in screen.
export function CloseProfileSection() {
  const session = useSession();
  const dateFormat: DateFormat = session.user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const timeZone = session.user?.timeZone ?? 'UTC';

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<DeletionFieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [pendingDeletion, setPendingDeletion] = useState<DeletionRequest | null>(null);
  const [deletion, setDeletion] = useState<Deletion | null>(null);

  function clearError(field: keyof DeletionFieldErrors): void {
    setErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  async function submitDeletion(payload: DeletionRequest): Promise<void> {
    if (submitting) return;
    setFormError(null);
    setSubmitting(true);
    try {
      const result = await requestProfileDeletion(payload);
      setPendingDeletion(null);
      setPassword('');
      setConfirm('');
      setErrors({});
      setDeletion(result);
    } catch (error) {
      if (isApiError(error) && error.code === 'INVALID_CREDENTIALS') {
        setErrors({ password: WRONG_CURRENT_PASSWORD_MESSAGE });
      } else if (isApiError(error) && error.code === 'REAUTH_REQUIRED') {
        setPendingDeletion(payload);
        setReauthOpen(true);
      } else if (isApiError(error) && error.code === 'VALIDATION_FAILED' && error.fields.length > 0) {
        const mapped: DeletionFieldErrors = {};
        for (const field of error.fields) {
          if (field.path === 'password' && mapped.password === undefined) {
            mapped.password = field.message;
          } else if (field.path === 'confirm' && mapped.confirm === undefined) {
            mapped.confirm = field.message;
          } else if (field.path !== 'password' && field.path !== 'confirm') {
            setFormError(error);
          }
        }
        setErrors(mapped);
        if (Object.keys(mapped).length === 0) setFormError(error);
      } else {
        setFormError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (submitting) return;
    const nextErrors: DeletionFieldErrors = {};
    const passwordCheck = validateSigninPassword(password);
    if (!passwordCheck.ok) nextErrors.password = passwordCheck.message;
    if (confirm === '') nextErrors.confirm = 'This field is required.';
    else if (confirm !== DELETION_CONFIRM_PHRASE) {
      nextErrors.confirm = 'Type DELETE MY ACCOUNT exactly (all capitals).';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    // The exact-phrase check above narrows the literal type required by DeletionRequest.confirm.
    void submitDeletion({ password, confirm: DELETION_CONFIRM_PHRASE });
  }

  const requestId = apiErrorRequestId(formError);

  return (
    <section aria-labelledby="security-close-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-close-heading" className="text-lg font-semibold">
          Close profile
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Closing a profile schedules deletion after a 30-day grace period. This cannot be undone
          after the grace period ends.
        </p>
      </div>

      {deletion !== null ? (
        <div className="space-y-4">
          <Alert variant="success" title="Profile deletion scheduled">
            <p>
              Your profile and its data are scheduled for deletion after the 30-day grace period.
              Every session, trusted device and recovery code has been revoked and both cookies
              have been cleared.
            </p>
          </Alert>
          <dl className="grid gap-2 text-sm sm:grid-cols-[minmax(0,14rem)_1fr]">
            <dt className="text-slate-600 dark:text-slate-400">Deletion requested at</dt>
            <dd className="font-medium">{formatTimestamp(deletion.requestedAt, dateFormat, timeZone)}</dd>
            <dt className="text-slate-600 dark:text-slate-400">Deletion effective at</dt>
            <dd className="font-medium">{formatTimestamp(deletion.effectiveAt, dateFormat, timeZone)}</dd>
          </dl>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Only a successful password sign-in before the effective time cancels the deletion.
            After that time the account is suspended, signing in is no longer possible, and the
            data is erased.
          </p>
          <Button onClick={() => void session.signOut()}>Continue to sign in</Button>
        </div>
      ) : (
        <>
          <Alert variant="warning" title="What closing your profile does">
            <ul className="list-disc space-y-1 pl-5">
              <li>
                Every active session, trusted device and recovery code is revoked immediately, and
                you are signed out.
              </li>
              <li>
                Your profile and all of its data — accounts, transactions, budgets, categories,
                tags, rates and settings — enter a 30-day grace period before deletion.
              </li>
              <li>
                Only a successful password sign-in during the grace period cancels the deletion and
                restores access (with a fresh set of recovery codes).
              </li>
              <li>
                After the grace period the account is suspended, no sign-in is possible, and your
                data is erased; audit identity is scrubbed and backups expire within 35 days of
                erasure. Data is never partially erased.
              </li>
            </ul>
          </Alert>

          <form
            onSubmit={handleSubmit}
            noValidate
            aria-label="Close profile"
            className="space-y-4"
          >
            {formError !== null ? (
              <Alert variant="error" title="Could not schedule profile deletion">
                <p>{deletionError(formError)}</p>
                {requestId !== null ? (
                  <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
                ) : null}
              </Alert>
            ) : null}
            <TextField
              label="Account password"
              name="deletionPassword"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                clearError('password');
                setFormError(null);
              }}
              hint="Your current password."
              error={errors.password ?? null}
              disabled={submitting}
              required
            />
            <TextField
              label="Type DELETE MY ACCOUNT to confirm"
              name="confirm"
              autoComplete="off"
              value={confirm}
              onChange={(event) => {
                setConfirm(event.target.value);
                clearError('confirm');
                setFormError(null);
              }}
              onBlur={() => {
                if (confirm !== '' && confirm !== DELETION_CONFIRM_PHRASE) {
                  setErrors((previous) => ({
                    ...previous,
                    confirm: 'Type DELETE MY ACCOUNT exactly (all capitals).',
                  }));
                }
              }}
              hint="Enter DELETE MY ACCOUNT exactly (all capitals)."
              error={errors.confirm ?? null}
              disabled={submitting}
              required
            />
            <Button type="submit" variant="danger" loading={submitting}>
              Close my profile
            </Button>
          </form>
        </>
      )}

      <ReauthDialog
        open={reauthOpen}
        title="Confirm your password to close your profile"
        description="Closing your profile needs a recent password entry. Re-enter your current password to continue."
        confirmLabel="Confirm and schedule deletion"
        onCancel={() => {
          setReauthOpen(false);
          setPendingDeletion(null);
        }}
        onReauthenticated={async () => {
          setReauthOpen(false);
          if (pendingDeletion !== null) await submitDeletion(pendingDeletion);
        }}
      />
    </section>
  );
}
