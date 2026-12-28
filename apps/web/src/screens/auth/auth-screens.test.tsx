import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { ApiError, getCsrfToken, setCsrfToken } from '../../lib/api-client';
import { endSession, fetchSession, recoverAccount, signIn, signUp } from '../../lib/auth-api';
import { SessionProvider } from '../../lib/session';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import type { RecoveryCodes, SigninResult, SignupResult, User } from '../../lib/types';

const metaMocks = vi.hoisted(() => ({ useLegalVersions: vi.fn() }));

vi.mock('../../lib/auth-api', () => ({
  signUp: vi.fn(),
  signIn: vi.fn(),
  recoverAccount: vi.fn(),
  fetchSession: vi.fn(),
  endSession: vi.fn(),
}));

vi.mock('../../lib/meta', () => ({
  useLegalVersions: () => metaMocks.useLegalVersions(),
  useCurrencies: () => ({ data: undefined, isPending: true, isError: false, error: null, refetch: vi.fn() }),
  fetchLegalVersions: vi.fn(),
  fetchCurrencies: vi.fn(),
  LEGAL_VERSIONS_QUERY_KEY: ['meta', 'legal'],
  CURRENCIES_QUERY_KEY: ['meta', 'currencies'],
  decimalPlacesFor: () => null,
}));

const user: User = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'alice',
  reportingCurrency: 'LKR',
  timeZone: 'Asia/Colombo',
  preferences: { dateFormat: 'DD/MM/YYYY', numberFormat: '1,234.56', theme: 'system' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

const legalData = { termsVersion: '2026-01', privacyNoticeVersion: '2026-01' };

const CODES = [
  'ABCDEFGHIJKLMNOPQRSTUVWXY2',
  'BCDEFGHIJKLMNOPQRSTUVWXY23',
  'CDEFGHIJKLMNOPQRSTUVWXY234',
  'DEFGHIJKLMNOPQRSTUVWXY2345',
  'EFGHIJKLMNOPQRSTUVWXY23456',
  'FGHIJKLMNOPQRSTUVWXY234567',
  'GHIJKLMNOPQRSTUVWXY2345672',
  'HIJKLMNOPQRSTUVWXY23456723',
  'IJKLMNOPQRSTUVWXY234567234',
  'JKLMNOPQRSTUVWXY2345672345',
];

function legalResult(overrides: Record<string, unknown> = {}) {
  return {
    data: legalData,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  };
}

function renderAppAt(hashPath: string) {
  window.history.replaceState(null, '', `/#${hashPath}`);
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <App />
      </SessionProvider>
    </QueryClientProvider>,
  );
}

async function findHeading(name: string): Promise<HTMLElement> {
  return screen.findByRole('heading', { level: 1, name });
}

async function renderSignedOut(hashPath: string, heading: string): Promise<void> {
  renderAppAt(hashPath);
  await findHeading(heading);
}

beforeEach(() => {
  vi.mocked(signUp).mockReset();
  vi.mocked(signIn).mockReset();
  vi.mocked(recoverAccount).mockReset();
  vi.mocked(fetchSession).mockReset();
  vi.mocked(endSession).mockReset();
  vi.mocked(fetchSession).mockRejectedValue(
    new ApiError({ status: 401, code: 'UNAUTHENTICATED', message: 'Authentication is required.' }),
  );
  metaMocks.useLegalVersions.mockReset();
  metaMocks.useLegalVersions.mockReturnValue(legalResult());
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
});

describe('SignInScreen', () => {
  it('renders an accessible sign-in form', async () => {
    await renderSignedOut('/signin', 'Sign in');
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
    await expectNoA11yViolations(document.body);
  });

  it('validates empty fields before calling the API', async () => {
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).not.toHaveBeenCalled();
    expect(screen.getAllByText('This field is required.')).toHaveLength(2);
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  });

  it('submits credentials, stores the CSRF token and enters the app', async () => {
    vi.mocked(signIn).mockResolvedValue({
      user,
      csrfToken: 'csrf-login',
      deletionCancelled: false,
      recoveryCodes: null,
    });
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'Alice' } });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'a long enough passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() =>
      expect(signIn).toHaveBeenCalledWith({ username: 'Alice', password: 'a long enough passphrase' }),
    );
    await findHeading('Dashboard');
    expect(getCsrfToken()).toBe('csrf-login');
    expect(screen.getByText('alice')).toBeInTheDocument();
  });

  it('shows generic invalid-credentials messaging with the request reference', async () => {
    vi.mocked(signIn).mockRejectedValue(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The credentials are not valid.',
        requestId: 'req-401',
      }),
    );
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The credentials you entered are not valid. Check them and try again.');
    expect(alert).toHaveTextContent('Reference: req-401');
  });

  it('shows a final, non-retryable account-closed state for a suspended profile (423)', async () => {
    vi.mocked(signIn).mockRejectedValue(
      new ApiError({
        status: 423,
        code: 'PROFILE_SUSPENDED',
        message: 'The profile is suspended.',
        requestId: 'req-423',
      }),
    );
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long enough passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Account closed');
    expect(alert).toHaveTextContent(
      'This account is closed because the deletion grace period ended. Data deletion is in progress, and signing in is no longer possible. The deletion cannot be cancelled.',
    );
    expect(await findHeading('Sign in')).toBeInTheDocument();
    // No retry loop: the sign-in form is replaced by the final message.
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('shows Retry-After seconds on 429', async () => {
    vi.mocked(signIn).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
        requestId: 'req-429',
        retryAfterSeconds: 45,
      }),
    );
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long enough passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Try again in 45 seconds.',
    );
  });

  it('maps server validation field errors onto the fields', async () => {
    vi.mocked(signIn).mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [{ path: 'username', code: 'USERNAME_RESERVED', message: 'Username is reserved' }],
      }),
    );
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long enough passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Username is reserved')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows one-time recovery codes when sign-in cancels a scheduled deletion', async () => {
    const result: SigninResult = {
      user,
      csrfToken: 'csrf-deletion',
      deletionCancelled: true,
      recoveryCodes: CODES,
    };
    vi.mocked(signIn).mockResolvedValue(result);
    await renderSignedOut('/signin', 'Sign in');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long enough passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await findHeading('Save your new recovery codes');
    expect(screen.getByText('Deletion cancelled')).toBeInTheDocument();
    expect(screen.getByText(/cancelled the scheduled deletion/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('shown once and stored nowhere else');
    const list = screen.getByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(within(list).getByText(CODES[0] ?? '')).toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    const continueButton = screen.getByRole('button', { name: 'Continue to Seer' });
    expect(continueButton).toBeDisabled();
    expect(getCsrfToken()).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    expect(continueButton).toBeEnabled();
    fireEvent.click(continueButton);
    await findHeading('Dashboard');
    expect(getCsrfToken()).toBe('csrf-deletion');
  });
});

describe('SignUpScreen', () => {
  it('renders an accessible sign-up form with the current legal versions', async () => {
    await renderSignedOut('/signup', 'Create your account');
    expect(screen.getByRole('checkbox', { name: /18 years or older/i })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /version 2026-01.*version 2026-01/i })).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('shows loading and error states for the legal versions request', async () => {
    metaMocks.useLegalVersions.mockReturnValue(
      legalResult({ data: undefined, isPending: true }),
    );
    await renderSignedOut('/signup', 'Create your account');
    expect(screen.getByRole('status')).toHaveTextContent('Loading account terms…');
  });

  it('surfaces a legal versions failure with retry', async () => {
    const refetch = vi.fn();
    metaMocks.useLegalVersions.mockReturnValue(
      legalResult({
        data: undefined,
        isPending: false,
        isError: true,
        error: new ApiError({ status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Try again shortly.' }),
        refetch,
      }),
    );
    await renderSignedOut('/signup', 'Create your account');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the current terms');
    expect(screen.getByRole('alert')).toHaveTextContent('Try again shortly.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('requires the adult affirmation and legal acceptance', async () => {
    await renderSignedOut('/signup', 'Create your account');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(signUp).not.toHaveBeenCalled();
    expect(screen.getAllByText('This field is required.')).toHaveLength(2);
    expect(screen.getByText('You must confirm that you are 18 or over.')).toBeInTheDocument();
    expect(
      screen.getByText('You must accept the Terms of Service and the Privacy Notice.'),
    ).toBeInTheDocument();
  });

  it('mirrors the username and password rules on the client', async () => {
    await renderSignedOut('/signup', 'Create your account');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByText('Username is reserved')).toBeInTheDocument();
    expect(screen.getByText('Password must be 15-64 Unicode code points')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'my ALICE long passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByText('Password must not contain the username')).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('submits the contract payload, shows recovery codes once and enters the app after acknowledgement', async () => {
    const result: SignupResult = { user, csrfToken: 'csrf-signup', recoveryCodes: CODES };
    vi.mocked(signUp).mockResolvedValue(result);
    await renderSignedOut('/signup', 'Create your account');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'Alice_01' } });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /18 years or older/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the Terms of Service/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith({
        username: 'Alice_01',
        password: 'correct horse battery staple',
        adultConfirmed: true,
        termsVersion: '2026-01',
        privacyNoticeVersion: '2026-01',
      }),
    );
    await findHeading('Save your recovery codes');
    expect(screen.getByRole('alert')).toHaveTextContent('shown once and stored nowhere else');
    expect(screen.getByText(/nobody, including the operator, can recover them/i)).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(getCsrfToken()).toBeNull();

    const continueButton = screen.getByRole('button', { name: 'Continue to Seer' });
    expect(continueButton).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(continueButton);
    await findHeading('Dashboard');
    expect(getCsrfToken()).toBe('csrf-signup');
    expect(window.location.hash).toBe('#/dashboard');
  });

  it('reports a taken username on the field', async () => {
    vi.mocked(signUp).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'USERNAME_TAKEN',
        message: 'That username is not available.',
        requestId: 'req-409',
      }),
    );
    await renderSignedOut('/signup', 'Create your account');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /18 years or older/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the Terms of Service/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('That username is not available.')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  });

  it('maps server validation fields and shows 429 retry messaging', async () => {
    vi.mocked(signUp).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          {
            path: 'password',
            code: 'PASSWORD_TOO_COMMON',
            message: 'Password does not meet the requirements.',
          },
        ],
      }),
    );
    await renderSignedOut('/signup', 'Create your account');
    const fillAndSubmit = (): void => {
      fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'correct horse battery staple' },
      });
      fireEvent.click(screen.getByRole('checkbox', { name: /18 years or older/i }));
      fireEvent.click(screen.getByRole('checkbox', { name: /accept the Terms of Service/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    };
    fillAndSubmit();
    expect(await screen.findByText('Password does not meet the requirements.')).toBeInTheDocument();

    vi.mocked(signUp).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
        requestId: 'req-429',
        retryAfterSeconds: 120,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Try again in 120 seconds.',
    );
  });

  it('has no axe violations with validation errors and on the one-time recovery codes panel', async () => {
    await renderSignedOut('/signup', 'Create your account');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('checkbox', { name: /18 years or older/i })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expectNoA11yViolations(document.body);

    vi.mocked(signUp).mockResolvedValue({
      user,
      csrfToken: 'csrf-signup-a11y',
      recoveryCodes: CODES,
    });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /18 years or older/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /accept the Terms of Service/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await findHeading('Save your recovery codes');
    await expectNoA11yViolations(document.body);
  });
});

describe('RecoveryScreen', () => {
  it('renders an accessible recovery form', async () => {
    await renderSignedOut('/recovery', 'Reset with a recovery code');
    expect(screen.getByLabelText('Recovery code')).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toBeInTheDocument();
    expect(screen.getByLabelText('Confirm new password')).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('validates required fields, code format, password rules and confirmation', async () => {
    await renderSignedOut('/recovery', 'Reset with a recovery code');
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(screen.getAllByText('This field is required.')).toHaveLength(4);
    expect(recoverAccount).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Recovery code'), { target: { value: 'not-a-code' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'alice long enough password' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'something else entirely' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(screen.getByText('Enter a 26-character recovery code.')).toBeInTheDocument();
    expect(screen.getByText('Password must not contain the username')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
    expect(recoverAccount).not.toHaveBeenCalled();
  });

  it('resets the password, shows new codes, and returns to sign-in without a session', async () => {
    const result: RecoveryCodes = { recoveryCodes: CODES };
    vi.mocked(recoverAccount).mockResolvedValue(result);
    await renderSignedOut('/recovery', 'Reset with a recovery code');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Recovery code'), {
      target: { value: 'ABCDEFGHIJKLMNOPQRSTUVWXY2' },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

    await waitFor(() =>
      expect(recoverAccount).toHaveBeenCalledWith({
        username: 'alice',
        recoveryCode: 'ABCDEFGHIJKLMNOPQRSTUVWXY2',
        newPassword: 'correct horse battery staple',
      }),
    );
    await findHeading('Save your new recovery codes');
    expect(screen.getByText(/every previous recovery code, session and trusted device has been revoked/i)).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(getCsrfToken()).toBeNull();

    const continueButton = screen.getByRole('button', { name: 'Continue to sign in' });
    expect(continueButton).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(continueButton);
    await findHeading('Sign in');
    expect(window.location.hash).toBe('#/signin');
    expect(getCsrfToken()).toBeNull();
  });

  it('shows generic invalid-credential copy for a wrong username or code', async () => {
    vi.mocked(recoverAccount).mockRejectedValue(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The credentials are not valid.',
        requestId: 'req-rec-401',
      }),
    );
    await renderSignedOut('/recovery', 'Reset with a recovery code');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Recovery code'), {
      target: { value: 'ABCDEFGHIJKLMNOPQRSTUVWXY2' },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'The username or recovery code is not valid. Check both and try again.',
    );
    expect(alert).toHaveTextContent('Reference: req-rec-401');
  });

  it('maps server newPassword validation errors and 429 messaging', async () => {
    vi.mocked(recoverAccount).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-rec-422',
        fields: [
          {
            path: 'newPassword',
            code: 'PASSWORD_TOO_COMMON',
            message: 'Password does not meet the requirements.',
          },
        ],
      }),
    );
    await renderSignedOut('/recovery', 'Reset with a recovery code');
    const fill = (): void => {
      fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
      fireEvent.change(screen.getByLabelText('Recovery code'), {
        target: { value: 'ABCDEFGHIJKLMNOPQRSTUVWXY2' },
      });
      fireEvent.change(screen.getByLabelText('New password'), {
        target: { value: 'correct horse battery staple' },
      });
      fireEvent.change(screen.getByLabelText('Confirm new password'), {
        target: { value: 'correct horse battery staple' },
      });
    };
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByText('Password does not meet the requirements.')).toBeInTheDocument();

    vi.mocked(recoverAccount).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
        requestId: 'req-rec-429',
        retryAfterSeconds: 3,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Try again in 3 seconds.',
    );
  });

  it('copies the codes to the clipboard when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    vi.mocked(recoverAccount).mockResolvedValue({ recoveryCodes: CODES });
    await renderSignedOut('/recovery', 'Reset with a recovery code');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Recovery code'), {
      target: { value: 'ABCDEFGHIJKLMNOPQRSTUVWXY2' },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    await screen.findByRole('button', { name: 'Copy codes' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy codes' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CODES.join('\n')));
    expect(await screen.findByText('Recovery codes copied to the clipboard.')).toBeInTheDocument();
  });
});
