import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { TextField } from '../../../components/TextField';
import {
  apiErrorRequestId,
  isApiError,
  setCsrfToken,
} from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import {
  validateNewPassword,
  validateSigninPassword,
} from '../../../lib/validation';
import { RecoveryCodesPanel } from '../../auth/RecoveryCodesPanel';
import { changePassword } from './security-api';
import {
  WRONG_CURRENT_PASSWORD_MESSAGE,
  securityErrorMessage,
} from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

interface FieldErrors {
  currentPassword?: string;
  newPassword?: string;
  confirmPassword?: string;
}

// Change password form (POST /security/password): verifies the current password, updates the
// hash, revokes other sessions/devices and returns fresh one-time recovery codes plus a
// rotated CSRF token. The one-time codes are shown once through RecoveryCodesPanel.
export function ChangePasswordSection() {
  const session = useSession();
  const username = session.user?.username ?? '';
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const [done, setDone] = useState(false);

  function clearError(field: keyof FieldErrors): void {
    setErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setDone(false);
    setFormError(null);
    const nextErrors: FieldErrors = {};
    const currentCheck = validateSigninPassword(currentPassword);
    if (!currentCheck.ok) nextErrors.currentPassword = currentCheck.message;
    const newCheck = validateNewPassword(newPassword, username);
    if (!newCheck.ok) nextErrors.newPassword = newCheck.message;
    if (confirmPassword === '') {
      nextErrors.confirmPassword = 'This field is required.';
    } else if (confirmPassword !== newPassword) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const result = await changePassword({ currentPassword, newPassword });
      setCsrfToken(result.csrfToken);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setErrors({});
      setCodes(result.recoveryCodes);
      void session.refresh();
    } catch (error) {
      if (isApiError(error) && error.code === 'INVALID_CREDENTIALS') {
        setErrors({ currentPassword: WRONG_CURRENT_PASSWORD_MESSAGE });
      } else if (isApiError(error) && error.code === 'VALIDATION_FAILED' && error.fields.length > 0) {
        const mapped: FieldErrors = {};
        for (const field of error.fields) {
          if (field.path === 'currentPassword' && mapped.currentPassword === undefined) {
            mapped.currentPassword = field.message;
          } else if (field.path === 'newPassword' && mapped.newPassword === undefined) {
            mapped.newPassword = field.message;
          } else if (field.path === 'currentPassword' || field.path === 'newPassword') {
            continue;
          } else {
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

  const requestId = apiErrorRequestId(formError);

  return (
    <section aria-labelledby="security-password-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-password-heading" className="text-lg font-semibold">
          Change password
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Changing your password revokes every other session and trusted device, rotates this
          session and replaces all recovery codes.
        </p>
      </div>

      {done ? (
        <Alert variant="success" title="Password changed">
          Other sessions and trusted devices were revoked, and your new recovery codes were issued.
        </Alert>
      ) : null}

      {codes !== null ? (
        <RecoveryCodesPanel
          codes={codes}
          intro={
            <p>
              Your password was changed. Every previous recovery code, other session and trusted
              device has been revoked. Save these 10 new one-time codes; they replace the old set
              and are stored nowhere else.
            </p>
          }
          continueLabel="Done"
          onContinue={() => {
            setCodes(null);
            setDone(true);
          }}
        />
      ) : (
        <form onSubmit={(event) => void handleSubmit(event)} noValidate aria-label="Change password" className="space-y-4">
          {formError !== null ? (
            <Alert variant="error" title="Could not change password">
              <p>{securityErrorMessage(formError, 'Could not change your password. Please try again.')}</p>
              {requestId !== null ? (
                <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
              ) : null}
            </Alert>
          ) : null}
          <TextField
            label="Current password"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => {
              setCurrentPassword(event.target.value);
              clearError('currentPassword');
            }}
            error={errors.currentPassword ?? null}
            disabled={submitting}
            required
          />
          <TextField
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => {
              setNewPassword(event.target.value);
              clearError('newPassword');
            }}
            hint="15–64 characters. Spaces and passphrases are welcome; it must not contain your username."
            error={errors.newPassword ?? null}
            disabled={submitting}
            required
          />
          <TextField
            label="Confirm new password"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              clearError('confirmPassword');
            }}
            error={errors.confirmPassword ?? null}
            disabled={submitting}
            required
          />
          <Button type="submit" loading={submitting}>
            Change password
          </Button>
        </form>
      )}
    </section>
  );
}
