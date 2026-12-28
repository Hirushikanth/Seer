import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPatch,
  apiPatchIdempotent,
  apiPostIdempotent,
  apiPutIdempotent,
  setCsrfToken,
} from './lib/api-client';
import { endSession, fetchSession } from './lib/auth-api';
import { navigate } from './lib/router';
import { SessionProvider } from './lib/session';
import { expectNoA11yViolations } from './test/axe';
import { createTestQueryClient } from './test/utils';
import type { CurrencyItem, SessionView, User } from './lib/types';

vi.mock('./lib/auth-api', () => ({
  signUp: vi.fn(),
  signIn: vi.fn(),
  recoverAccount: vi.fn(),
  fetchSession: vi.fn(),
  endSession: vi.fn(),
}));

vi.mock('./lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPatch: vi.fn(),
    apiPatchIdempotent: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPutIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

const CURRENCIES: readonly CurrencyItem[] = [
  { code: 'LKR', decimalPlaces: 2 },
  { code: 'USD', decimalPlaces: 2 },
  { code: 'JPY', decimalPlaces: 0 },
];

function installCalmApi(): void {
  vi.mocked(apiGet).mockImplementation(async (path: string) => {
    switch (path) {
      case '/meta/currencies':
        return { items: CURRENCIES } as never;
      case '/meta/legal':
        return { termsVersion: '2026-01', privacyNoticeVersion: '2026-01' } as never;
      case '/dashboard':
        return {
          accounts: [],
          netWorth: { amount: '0.00', currency: 'LKR', uncovered: [] },
          exchangeDifference: { amount: '0.00', currency: 'LKR', uncovered: [] },
          income: { amount: '0.00', currency: 'LKR', uncovered: [] },
          expenses: { amount: '0.00', currency: 'LKR', uncovered: [] },
          netCashFlow: { amount: '0.00', currency: 'LKR', uncovered: [] },
          spendingByCategory: [],
          recent: [],
          budgets: [],
          ratesUsed: [],
        } as never;
      case '/reports/income-expense':
        return { periods: [], ratesUsed: [] } as never;
      case '/reports/categories':
        return { items: [], ratesUsed: [] } as never;
      case '/reports/balance-history':
        return { points: [], ratesUsed: [] } as never;
      case '/accounts':
        return { items: [] } as never;
      case '/categories':
        return { items: [] } as never;
      case '/tags':
        return { items: [] } as never;
      case '/transactions':
        return { items: [], nextCursor: null } as never;
      case '/transaction-drafts':
        return { items: [], nextCursor: null } as never;
      case '/budgets':
        return { items: [] } as never;
      case '/rates/manual':
        return { items: [] } as never;
      case '/settings':
        return user as never;
      case '/sessions':
        return { items: [] } as never;
      case '/trusted-devices':
        return { items: [] } as never;
      case '/auth/device-reset':
        throw new ApiError({
          status: 404,
          code: 'NOT_FOUND',
          message: 'No device reset request exists.',
          requestId: 'req-reset-404',
        });
      default:
        throw new Error(`Unexpected GET ${path}`);
    }
  });
}

const user: User = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'alice',
  reportingCurrency: 'LKR',
  timeZone: 'Asia/Colombo',
  preferences: { dateFormat: 'DD/MM/YYYY', numberFormat: '1,234.56', theme: 'dark' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

function sessionView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    user,
    csrfToken: 'csrf-abc',
    reauthenticatedUntil: null,
    expiresAt: '2026-12-31T00:00:00.000Z',
    pendingDeviceReset: null,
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

beforeEach(() => {
  vi.mocked(fetchSession).mockReset();
  vi.mocked(endSession).mockReset();
  vi.mocked(fetchSession).mockResolvedValue(sessionView());
  vi.mocked(endSession).mockResolvedValue(undefined);
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPatch).mockReset();
  vi.mocked(apiPatchIdempotent).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPutIdempotent).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
  installCalmApi();
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
  document.documentElement.removeAttribute('data-theme');
});

describe('App shell (authenticated)', () => {
  it('renders the skip link, primary nav, user menu and main landmark without axe violations', async () => {
    renderAppAt('/accounts');
    await findHeading('Accounts');
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute(
      'href',
      '#main-content',
    );
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    expect(nav).toBeInTheDocument();
    for (const label of [
      'Dashboard',
      'Accounts',
      'Categories',
      'Tags',
      'New entry',
      'Drafts',
      'History',
      'Budgets',
      'Rates',
      'Reports',
      'Settings',
    ]) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: 'Security' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy notice' })).toHaveAttribute(
      'href',
      '#/privacy',
    );
    expect(screen.getByRole('link', { name: 'Accounts' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Settings' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('applies the stored theme preference to the document root', async () => {
    renderAppAt('/accounts');
    await findHeading('Accounts');
    await waitFor(() => expect(document.documentElement.dataset['theme']).toBe('dark'));
  });

  it('moves focus to the main landmark when the skip link is used', async () => {
    renderAppAt('/accounts');
    await findHeading('Accounts');
    const main = screen.getByRole('main');
    fireEvent.click(screen.getByRole('link', { name: 'Skip to main content' }));
    expect(main).toHaveFocus();
    expect(window.location.hash).toBe('#/accounts');
  });

  it.each([
    ['/dashboard', 'Dashboard'],
    ['/accounts', 'Accounts'],
    ['/categories', 'Categories'],
    ['/tags', 'Tags'],
    ['/entry', 'New entry'],
    ['/drafts', 'Drafts'],
    ['/history', 'History'],
    ['/budgets', 'Budgets'],
    ['/rates', 'Manual rates'],
    ['/reports', 'Reports'],
    ['/settings', 'Settings'],
    ['/settings/security', 'Security'],
  ])('renders the %s screen against mocked API data without error states', async (path, heading) => {
    renderAppAt(path);
    expect(await findHeading(heading)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Loading /)).not.toBeInTheDocument());
    expect(screen.queryByText(/Could not load/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unable to reach the server/)).not.toBeInTheDocument();
    expect(apiGet).toHaveBeenCalled();
  });

  it('renders a not-found block for unknown routes', async () => {
    renderAppAt('/nope');
    expect(await findHeading('Page not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Dashboard' })).toHaveAttribute(
      'href',
      '#/dashboard',
    );
  });

  it('redirects the root path and auth routes to the default screen when authenticated', async () => {
    renderAppAt('/');
    await findHeading('Dashboard');
    expect(window.location.hash).toBe('#/dashboard');

    act(() => navigate('/signin'));
    await waitFor(() => expect(window.location.hash).toBe('#/dashboard'));
  });

  it('shows the persistent pending trusted-device reset banner with formatted times and cancellation guidance in every active session', async () => {
    vi.mocked(fetchSession).mockResolvedValue(
      sessionView({
        pendingDeviceReset: {
          status: 'PENDING',
          requestedAt: '2026-12-01T00:00:00.000Z',
          effectiveAt: '2030-12-03T00:00:00.000Z',
          expiresAt: '2030-12-10T00:00:00.000Z',
        },
      }),
    );
    renderAppAt('/accounts');
    await findHeading('Accounts');

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Trusted-device reset pending');
    expect(banner).toHaveTextContent('A password reset was requested from a trusted device.');
    expect(banner).toHaveTextContent('It becomes effective at 03/12/2030 05:30');
    expect(banner).toHaveTextContent('expires at 10/12/2030 05:30');
    expect(banner).toHaveTextContent('sign in with your password');
    expect(banner).toHaveTextContent('use a recovery code');
    expect(banner).toHaveTextContent('cancel it from a session created before the request');
    // Persistent, not a pop-up: there is no dismiss control, only the review link.
    expect(within(banner).queryByRole('button')).not.toBeInTheDocument();
    const review = within(banner).getByRole('link', { name: 'Review in security settings' });
    expect(review).toHaveAttribute('href', '#/settings/security');
    await expectNoA11yViolations(document.body);

    // Keyboard operability: the banner's review link is focusable and follows the link.
    review.focus();
    expect(review).toHaveFocus();
    fireEvent.click(review);
    expect(await findHeading('Security')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/settings/security');
    // Still present on another screen (every active session).
    expect(screen.getByText('Trusted-device reset pending')).toBeInTheDocument();
  });

  it('omits the reset banner when no request is pending', async () => {
    renderAppAt('/accounts');
    await findHeading('Accounts');
    expect(screen.queryByText('Trusted-device reset pending')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Review in security settings' })).not.toBeInTheDocument();
  });

  it('shows the reset banner on the security settings screen too', async () => {
    vi.mocked(fetchSession).mockResolvedValue(
      sessionView({
        pendingDeviceReset: {
          status: 'PENDING',
          requestedAt: '2026-12-01T00:00:00.000Z',
          effectiveAt: '2030-12-03T00:00:00.000Z',
          expiresAt: '2030-12-10T00:00:00.000Z',
        },
      }),
    );
    renderAppAt('/settings');
    await findHeading('Settings');
    expect(screen.getByText('Trusted-device reset pending')).toBeInTheDocument();
  });

  it('signs out and returns to the sign-in screen', async () => {
    renderAppAt('/accounts');
    await findHeading('Accounts');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await findHeading('Sign in');
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/signin');
  });
});

describe('App states', () => {
  it('renders the public privacy page without a session and with a back link when signed in', async () => {
    window.history.replaceState(null, '', '/#/privacy');
    vi.mocked(fetchSession).mockRejectedValueOnce(
      new ApiError({ status: 401, code: 'UNAUTHENTICATED', message: 'Authentication is required.' }),
    );
    renderAppAt('/privacy');
    expect(await findHeading('Privacy Notice')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Current notice version:/)).toHaveTextContent('2026-01'));
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('shows the privacy page with an in-app back link when signed in', async () => {
    renderAppAt('/privacy');
    expect(await findHeading('Privacy Notice')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Seer' })).toHaveAttribute(
      'href',
      '#/dashboard',
    );
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('shows the sign-in screen when unauthenticated at the root', async () => {
    vi.mocked(fetchSession).mockRejectedValue(
      new ApiError({ status: 401, code: 'UNAUTHENTICATED', message: 'Authentication is required.' }),
    );
    renderAppAt('/');
    expect(await findHeading('Sign in')).toBeInTheDocument();
  });

  it('shows the read-only suspended shell with disabled nav when the profile is suspended (423)', async () => {
    vi.mocked(fetchSession).mockRejectedValue(
      new ApiError({ status: 423, code: 'PROFILE_SUSPENDED', message: 'The profile is suspended.' }),
    );
    renderAppAt('/accounts');
    expect(await findHeading('Profile suspended')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Read-only: profile suspended');
    expect(screen.queryByRole('link', { name: 'Accounts' })).not.toBeInTheDocument();
    const disabledItem = screen.getByText('Accounts');
    expect(disabledItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('shows a full-page error with retry when the bootstrap request fails', async () => {
    vi.mocked(fetchSession).mockRejectedValueOnce(
      new ApiError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
        requestId: 'req-boot',
      }),
    );
    renderAppAt('/accounts');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Seer could not start');
    expect(alert).toHaveTextContent('Reference: req-boot');
    expect(screen.getByRole('heading', { level: 1, name: 'Seer' })).toBeInTheDocument();

    vi.mocked(fetchSession).mockResolvedValueOnce(sessionView());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await findHeading('Accounts')).toBeInTheDocument();
  });
});
