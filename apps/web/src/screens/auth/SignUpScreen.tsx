import { useState, type FormEvent } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Link } from '../../components/Router';
import { LoadingState, ErrorState } from '../../components/States';
import { TextField } from '../../components/TextField';
import { isApiError } from '../../lib/api-client';
import { signUp } from '../../lib/auth-api';
import { useLegalVersions } from '../../lib/meta';
import { useSession } from '../../lib/session-context';
import type { SignupResult } from '../../lib/types';
import { normalizeUsername, validateNewPassword, validateUsername } from '../../lib/validation';
import { AuthError } from './AuthError';
import { AuthLayout } from './AuthLayout';
import { RecoveryCodesPanel } from './RecoveryCodesPanel';

interface FieldErrors {
  username?: string;
  password?: string;
  adultConfirmed?: string;
  legalAccepted?: string;
}

export function SignUpScreen() {
  const { establishSession } = useSession();
  const legal = useLegalVersions();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SignupResult | null>(null);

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
    const passwordCheck = validateNewPassword(password, username);
    if (!passwordCheck.ok) nextErrors.password = passwordCheck.message;
    if (!adultConfirmed) nextErrors.adultConfirmed = 'You must confirm that you are 18 or over.';
    if (!legalAccepted) {
      nextErrors.legalAccepted = 'You must accept the Terms of Service and the Privacy Notice.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || legal.data === undefined) return;

    setSubmitting(true);
    try {
      const signedUp = await signUp({
        username: normalizeUsername(username),
        password,
        adultConfirmed: true,
        termsVersion: legal.data.termsVersion,
        privacyNoticeVersion: legal.data.privacyNoticeVersion,
      });
      setResult(signedUp);
    } catch (error) {
      if (isApiError(error) && error.code === 'USERNAME_TAKEN') {
        setErrors({ username: error.message });
      } else if (isApiError(error) && error.code === 'VALIDATION_FAILED') {
        const mapped: FieldErrors = {};
        const usernameError = error.fieldError('username');
        if (usernameError !== null) mapped.username = usernameError;
        const passwordError = error.fieldError('password');
        if (passwordError !== null) mapped.password = passwordError;
        const adultError = error.fieldError('adultConfirmed');
        if (adultError !== null) mapped.adultConfirmed = adultError;
        const legalError =
          error.fieldError('termsVersion') ?? error.fieldError('privacyNoticeVersion');
        if (legalError !== null) mapped.legalAccepted = legalError;
        setErrors(mapped);
        if (Object.keys(mapped).length === 0) setFormError(error);
      } else {
        setFormError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (result !== null) {
    return (
      <AuthLayout title="Save your recovery codes" subtitle="Your account is ready">
        <RecoveryCodesPanel
          codes={result.recoveryCodes}
          intro={
            <p>
              Welcome, <strong>{result.user.username}</strong>. These 10 one-time codes are your
              only way back in if you forget your password. Nobody, including the operator, can
              recover them for you.
            </p>
          }
          continueLabel="Continue to Seer"
          onContinue={() => establishSession(result)}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="No email or phone number needed."
      footer={
        <p className="text-center text-sm text-slate-600 dark:text-slate-400">
          Already have an account?{' '}
          <Link
            to="/signin"
            className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
          >
            Sign in
          </Link>
        </p>
      }
    >
      {legal.isPending ? (
        <LoadingState label="Loading account terms…" />
      ) : legal.isError ? (
        <ErrorState
          error={legal.error}
          title="Could not load the current terms"
          onRetry={() => void legal.refetch()}
        />
      ) : legal.data === undefined ? (
        <LoadingState label="Loading account terms…" />
      ) : (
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
            hint="3–32 characters: a letter followed by letters, digits, underscores or hyphens."
            error={errors.username ?? null}
            required
          />
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              clearError('password');
            }}
            hint="15–64 characters. Spaces and passphrases are welcome; it must not contain your username."
            error={errors.password ?? null}
            required
          />
          <Checkbox
            label="I confirm that I am 18 years or older."
            checked={adultConfirmed}
            onChange={(event) => {
              setAdultConfirmed(event.target.checked);
              clearError('adultConfirmed');
            }}
            error={errors.adultConfirmed ?? null}
          />
          <Checkbox
            label={`I accept the Terms of Service (version ${legal.data.termsVersion}) and the Privacy Notice (version ${legal.data.privacyNoticeVersion}).`}
            checked={legalAccepted}
            onChange={(event) => {
              setLegalAccepted(event.target.checked);
              clearError('legalAccepted');
            }}
            error={errors.legalAccepted ?? null}
          />
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Read the{' '}
            <a
              href="#/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
            >
              Privacy Notice
            </a>{' '}
            before you accept it.
          </p>
          <Button type="submit" fullWidth loading={submitting}>
            {submitting ? 'Creating account…' : 'Create account'}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
