import { useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { Link } from '../../components/Router';
import { isApiError } from '../../lib/api-client';
import { signIn } from '../../lib/auth-api';
import { useSession } from '../../lib/session-context';
import type { SigninResult } from '../../lib/types';
import { normalizeUsername, validateSigninPassword, validateUsername } from '../../lib/validation';
import { AuthError } from './AuthError';
import { AuthLayout } from './AuthLayout';
import { RecoveryCodesPanel } from './RecoveryCodesPanel';

interface FieldErrors {
  username?: string;
  password?: string;
}

export function SignInScreen() {
  const { establishSession } = useSession();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState<SigninResult | null>(null);
  const [suspended, setSuspended] = useState(false);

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
    const passwordCheck = validateSigninPassword(password);
    if (!passwordCheck.ok) nextErrors.password = passwordCheck.message;
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const result = await signIn({ username: normalizeUsername(username), password });
      if (result.deletionCancelled && result.recoveryCodes !== null) {
        setPending(result);
      } else {
        establishSession(result);
      }
    } catch (error) {
      if (isApiError(error) && (error.status === 423 || error.code === 'PROFILE_SUSPENDED')) {
        setSuspended(true);
        setPassword('');
        setFormError(null);
      } else if (isApiError(error) && error.code === 'VALIDATION_FAILED') {
        const mapped: FieldErrors = {};
        const usernameError = error.fieldError('username');
        if (usernameError !== null) mapped.username = usernameError;
        const passwordError = error.fieldError('password');
        if (passwordError !== null) mapped.password = passwordError;
        setErrors(mapped);
        if (Object.keys(mapped).length === 0) setFormError(error);
      } else {
        setFormError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (suspended) {
    return (
      <AuthLayout title="Sign in" subtitle="This account is closed.">
        <Alert variant="error" title="Account closed">
          <p>
            This account is closed because the deletion grace period ended. Data deletion is in
            progress, and signing in is no longer possible. The deletion cannot be cancelled.
          </p>
        </Alert>
      </AuthLayout>
    );
  }

  if (pending !== null && pending.recoveryCodes !== null) {
    return (
      <AuthLayout
        title="Save your new recovery codes"
        subtitle="Your scheduled deletion was cancelled"
      >
        <RecoveryCodesPanel
          codes={pending.recoveryCodes}
          intro={
            <>
              <Alert variant="success" title="Deletion cancelled">
                <p>
                  Signing in with your password cancelled the scheduled deletion of{' '}
                  <strong>{pending.user.username}</strong>, and your access has been restored.
                </p>
              </Alert>
              <p className="mt-3">
                A new set of recovery codes has been issued and replaces any earlier set. Save them
                before continuing.
              </p>
            </>
          }
          continueLabel="Continue to Seer"
          onContinue={() => establishSession(pending)}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Welcome back to Seer."
      footer={
        <p className="text-center text-sm text-slate-600 dark:text-slate-400">
          New to Seer?{' '}
          <Link
            to="/signup"
            className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
          >
            Create an account
          </Link>{' '}
          ·{' '}
          <Link
            to="/recovery"
            className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
          >
            Reset with a recovery code
          </Link>{' '}
          ·{' '}
          <a
            href="#/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
          >
            Privacy notice
          </a>
        </p>
      }
    >
      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        {formError !== null ? <AuthError error={formError} /> : null}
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
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            clearError('password');
          }}
          error={errors.password ?? null}
          required
        />
        <Button type="submit" fullWidth loading={submitting}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthLayout>
  );
}
