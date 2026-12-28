import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet, getCsrfToken, setCsrfToken } from './api-client';
import { SessionProvider } from './session';
import { useSession } from './session-context';
import type { User } from './types';

const user: User = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'alice',
  reportingCurrency: 'LKR',
  timeZone: 'Asia/Colombo',
  preferences: { dateFormat: 'DD/MM/YYYY', numberFormat: '1,234.56', theme: 'system' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message, requestId: 'req-session' } }, status);
}

function Probe() {
  const session = useSession();
  return (
    <div>
      <span data-testid="status">{session.status}</span>
      <span data-testid="user">{session.user?.username ?? 'none'}</span>
      <span data-testid="currency">{session.user?.reportingCurrency ?? 'none'}</span>
      <span data-testid="theme">{session.user?.preferences.theme ?? 'none'}</span>
      <span data-testid="csrf">{session.csrfToken ?? 'none'}</span>
      <span data-testid="reset">{session.pendingDeviceReset?.status ?? 'none'}</span>
      <span data-testid="expires">{session.expiresAt ?? 'none'}</span>
      <button type="button" onClick={() => void apiGet('/accounts').catch(() => undefined)}>
        Call accounts
      </button>
      <button
        type="button"
        onClick={() =>
          session.updateUser({
            ...user,
            reportingCurrency: 'USD',
            timeZone: 'UTC',
            preferences: { ...user.preferences, theme: 'dark', dateFormat: 'YYYY-MM-DD' },
          })
        }
      >
        Update user
      </button>
      <button type="button" onClick={() => void session.signOut()}>
        Sign out
      </button>
      <button type="button" onClick={() => void session.refresh()}>
        Refresh
      </button>
    </div>
  );
}

function renderSession() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <Probe />
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe('SessionProvider', () => {
  it('bootstraps from GET /session and exposes user, csrf token and reset banner', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        user,
        csrfToken: 'csrf-abc',
        reauthenticatedUntil: null,
        expiresAt: '2026-12-31T00:00:00.000Z',
        pendingDeviceReset: {
          status: 'PENDING',
          requestedAt: '2026-12-01T00:00:00.000Z',
          effectiveAt: '2026-12-03T00:00:00.000Z',
          expiresAt: '2026-12-10T00:00:00.000Z',
        },
      }),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(screen.getByTestId('user')).toHaveTextContent('alice');
    expect(screen.getByTestId('csrf')).toHaveTextContent('csrf-abc');
    expect(screen.getByTestId('reset')).toHaveTextContent('PENDING');
    expect(getCsrfToken()).toBe('csrf-abc');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/api/v1/session');
    expect(init?.credentials).toBe('same-origin');
  });

  it('updateUser replaces only the user and leaves csrf, device reset and expiry untouched', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        user,
        csrfToken: 'csrf-keep',
        reauthenticatedUntil: '2026-12-20T00:00:00.000Z',
        expiresAt: '2026-12-31T00:00:00.000Z',
        pendingDeviceReset: {
          status: 'PENDING',
          requestedAt: '2026-12-01T00:00:00.000Z',
          effectiveAt: '2026-12-03T00:00:00.000Z',
          expiresAt: '2026-12-10T00:00:00.000Z',
        },
      }),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(screen.getByTestId('currency')).toHaveTextContent('LKR');

    fireEvent.click(screen.getByRole('button', { name: 'Update user' }));
    expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    expect(screen.getByTestId('currency')).toHaveTextContent('USD');
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(screen.getByTestId('csrf')).toHaveTextContent('csrf-keep');
    expect(screen.getByTestId('reset')).toHaveTextContent('PENDING');
    expect(screen.getByTestId('expires')).toHaveTextContent('2026-12-31T00:00:00.000Z');
    expect(getCsrfToken()).toBe('csrf-keep');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats 401 as unauthenticated', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(401, 'UNAUTHENTICATED', 'Authentication is required.'),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('csrf')).toHaveTextContent('none');
    expect(getCsrfToken()).toBeNull();
  });

  it('treats 423 as suspended', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(423, 'PROFILE_SUSPENDED', 'The profile is suspended.'),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('suspended'));
  });

  it('surfaces other bootstrap failures as error and retries on refresh', async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred.'));
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('error'));

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        user,
        csrfToken: 'csrf-retry',
        reauthenticatedUntil: null,
        expiresAt: null,
        pendingDeviceReset: null,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));
    expect(getCsrfToken()).toBe('csrf-retry');
  });

  it('drops to unauthenticated when an API call returns 401 UNAUTHENTICATED', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        user,
        csrfToken: 'csrf-abc',
        reauthenticatedUntil: null,
        expiresAt: '2026-12-31T00:00:00.000Z',
        pendingDeviceReset: null,
      }),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));

    fetchMock.mockResolvedValueOnce(
      errorResponse(401, 'UNAUTHENTICATED', 'Authentication is required.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Call accounts' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    expect(getCsrfToken()).toBeNull();
  });

  it('switches to suspended when an API call returns 423', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        user,
        csrfToken: 'csrf-abc',
        reauthenticatedUntil: null,
        expiresAt: '2026-12-31T00:00:00.000Z',
        pendingDeviceReset: null,
      }),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));

    fetchMock.mockResolvedValueOnce(
      errorResponse(423, 'PROFILE_SUSPENDED', 'The profile is suspended.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Call accounts' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('suspended'));
    expect(screen.getByTestId('user')).toHaveTextContent('alice');
  });

  it('signs out with DELETE /session + CSRF and routes to sign-in', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        user,
        csrfToken: 'csrf-signout',
        reauthenticatedUntil: null,
        expiresAt: '2026-12-31T00:00:00.000Z',
        pendingDeviceReset: null,
      }),
    );
    renderSession();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('authenticated'));

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated'));
    const call = fetchMock.mock.calls[1];
    expect(String(call?.[0])).toBe('/api/v1/session');
    expect(call?.[1]?.method).toBe('DELETE');
    expect(new Headers(call?.[1]?.headers).get('X-CSRF-Token')).toBe('csrf-signout');
    expect(window.location.hash).toBe('#/signin');
    expect(getCsrfToken()).toBeNull();
  });
});
