import { useState, type FormEvent } from 'react';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { Link } from '../../components/Router';
import { isApiError } from '../../lib/api-client';
import { recoverAccount } from '../../lib/auth-api';
import { navigate } from '../../lib/router';
import {
  normalizeUsername,
  validateNewPassword,
  validateRecoveryCode,
  validateUsername,
} from '../../lib/validation';
import { AuthError } from './AuthError';
import { AuthLayout } from './AuthLayout';
import { RecoveryCodesPanel } from './RecoveryCodesPanel';

interface FieldErrors {
  username?: string;
  recoveryCode?: string;
  newPassword?: string;
  confirmPassword?: string;
}

export function RecoveryScreen() {
  const [username, setUsername] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [newCodes, setNewCodes] = useState<readonly string[] | null>(null);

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
    setFormError(null);
    const nextErrors: FieldErrors = {};
    const usernameCheck = validateUsername(username);
    if (!usernameCheck.ok) nextErrors.username = usernameCheck.message;
    const codeCheck = validateRecoveryCode(recoveryCode);
    if (!codeCheck.ok) nextErrors.recoveryCode = codeCheck.message;
    const passwordCheck = validateNewPassword(newPassword, username);
    if (!passwordCheck.ok) nextErrors.newPassword = passwordCheck.message;
    if (confirmPassword === '') {
      nextErrors.confirmPassword = 'This field is required.';
    } else if (confirmPassword !== newPassword) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const result = await recoverAccount({
        username: normalizeUsername(username),
        recoveryCode,
        newPassword,
      });
      setNewCodes(result.recoveryCodes);
    } catch (error) {
      if (isApiError(error) && error.code === 'VALIDATION_FAILED') {
        const mapped: FieldErrors = {};
        const usernameError = error.fieldError('username');
        if (usernameError !== null) mapped.username = usernameError;
        const codeError = error.fieldError('recoveryCode');
        if (codeError !== null) mapped.recoveryCode = codeError;
        const passwordError = error.fieldError('newPassword');
        if (passwordError !== null) mapped.newPassword = passwordError;
        setErrors(mapped);
        if (Object.keys(mapped).length === 0) setFormError(error);
      } else {
        setFormError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (newCodes !== null) {
    return (
      <AuthLayout title="Save your new recovery codes" subtitle="Your password has been reset">
        <RecoveryCodesPanel
          codes={newCodes}
          intro={
            <p>
              Every previous recovery code, session and trusted device has been revoked. Save these
              10 new one-time codes; they replace the old set and are stored nowhere else. Next,
              sign in with your new password.
            </p>
          }
          continueLabel="Continue to sign in"
          onContinue={() => navigate('/signin', { replace: true })}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Reset with a recovery code"
      subtitle="Using a code ends every session and replaces all recovery codes."
      footer={
        <p className="text-center text-sm text-slate-600 dark:text-slate-400">
          Remembered your password?{' '}
          <Link
            to="/signin"
            className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
          >
            Back to sign in
          </Link>
        </p>
      }
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {formError !== null ? (
          <AuthError
            error={formError}
            invalidCredentialsText="The username or recovery code is not valid. Check both and try again."
          />
        ) : null}
        <TextField
          label="Username"
          name="username"
          autoComplete="username"
          value={username}
          onChange={(event) => {
            setUsername(event.target.value);
            clearError('username');
          }}
          error={errors.username ?? null}
          required
        />
        <TextField
          label="Recovery code"
          name="recoveryCode"
          autoComplete="off"
          value={recoveryCode}
          onChange={(event) => {
            setRecoveryCode(event.target.value);
            clearError('recoveryCode');
          }}
          hint="26 characters: letters A–Z and digits 2–7. Letter case does not matter."
          error={errors.recoveryCode ?? null}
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
          required
        />
        <Button type="submit" fullWidth loading={submitting}>
          {submitting ? 'Resetting password…' : 'Reset password'}
        </Button>
      </form>
    </AuthLayout>
  );
}
