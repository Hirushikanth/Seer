import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiPost, getCsrfToken, setCsrfToken } from '../../../lib/api-client';
import type { Deletion, User } from '../../../lib/types';
import { expectNoA11yViolations } from '../../../test/axe';
import { createTestQueryClient } from '../../../test/utils';
import { CloseProfileSection } from './CloseProfileSection';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('../../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPost: vi.fn(),
    apiDelete: vi.fn(),
    apiPostDownload: vi.fn(),
  };
});

vi.mock('../../../lib/session-context', () => ({
  useSession: () => ({
    status: 'authenticated',
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'alice',
      reportingCurrency: 'LKR',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1,234.56',
        theme: 'system',
        defaultAccountId: null,
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    } as User,
    csrfToken: 'csrf-1',
    pendingDeviceReset: null,
    reauthenticatedUntil: null,
    expiresAt: null,
    error: null,
    establishSession: vi.fn(),
    updateUser: vi.fn(),
    signOut: mocks.signOut,
    refresh: mocks.refresh,
  }),
}));

const DELETION: Deletion = {
  requestedAt: '2026-12-29T00:00:00.000Z',
  effectiveAt: '2027-01-28T00:00:00.000Z',
};

function renderSection() {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <main>
        <CloseProfileSection />
      </main>
    </QueryClientProvider>,
  );
}

function fill(password: string, confirm: string): void {
  fireEvent.change(screen.getByLabelText('Account password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Type DELETE MY ACCOUNT to confirm'), {
    target: { value: confirm },
  });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  mocks.refresh.mockReset();
  mocks.refresh.mockResolvedValue(undefined);
  mocks.signOut.mockReset();
  mocks.signOut.mockResolvedValue(undefined);
  setCsrfToken(null);
});

describe('CloseProfileSection', () => {
  it('renders the explicit warning copy, the password field and the exact-phrase confirm field accessibly', () => {
    renderSection();
    const region = screen.getByRole('region', { name: 'Close profile' });
    expect(region).toHaveTextContent('30-day grace period');
    expect(region).toHaveTextContent('Every active session, trusted device and recovery code is revoked immediately');
    expect(region).toHaveTextContent('Only a successful password sign-in during the grace period cancels the deletion');
    expect(region).toHaveTextContent('no sign-in is possible');
    expect(region).toHaveTextContent('Data is never partially erased.');
    expect(within(region).getByLabelText('Account password')).toHaveAttribute('type', 'password');
    expect(within(region).getByLabelText('Account password')).toHaveAttribute(
      'autocomplete',
      'current-password',
    );
    expect(within(region).getByLabelText('Type DELETE MY ACCOUNT to confirm')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Close my profile' })).toBeInTheDocument();
    return expectNoA11yViolations(document.body);
  });

  it('shows confirm mismatches before submit and validates empty, long and inexact input without calling the API', () => {
    renderSection();
    const region = screen.getByRole('region', { name: 'Close profile' });
    const confirmInput = within(region).getByLabelText('Type DELETE MY ACCOUNT to confirm');

    // Validation is visible on blur before the form is submitted.
    fireEvent.change(confirmInput, { target: { value: 'delete my account' } });
    fireEvent.blur(confirmInput);
    expect(
      within(region).getByText('Type DELETE MY ACCOUNT exactly (all capitals).'),
    ).toBeInTheDocument();

    fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));
    expect(within(region).getAllByText('This field is required.')).toHaveLength(1);
    expect(within(region).getByText('Type DELETE MY ACCOUNT exactly (all capitals).')).toBeInTheDocument();
    expect(within(region).getByLabelText('Account password')).toHaveAttribute('aria-invalid', 'true');
    expect(apiPost).not.toHaveBeenCalled();

    fill('p'.repeat(257), 'DELETE MY ACCOUNT');
    fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));
    expect(
      within(region).getByText('Password must be 1-256 characters.'),
    ).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    // Wrong case, extra whitespace and a prefix are all rejected exactly.
    for (const candidate of ['DELETE MY ACCOUNT ', 'DELETE MY ACCOUNTS', 'Delete my account']) {
      fill('my current password', candidate);
      fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));
      expect(
        within(region).getByText('Type DELETE MY ACCOUNT exactly (all capitals).'),
      ).toBeInTheDocument();
    }
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('schedules deletion with the exact DeletionRequest body, shows requestedAt/effectiveAt and continues to sign-in', async () => {
    vi.mocked(apiPost).mockResolvedValue(DELETION as never);
    renderSection();
    const region = screen.getByRole('region', { name: 'Close profile' });
    fill('my current password', 'DELETE MY ACCOUNT');
    fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/profile/deletion', {
        password: 'my current password',
        confirm: 'DELETE MY ACCOUNT',
      }),
    );
    expect(vi.mocked(apiPost).mock.calls[0]).toHaveLength(2);
    expect(Object.keys(vi.mocked(apiPost).mock.calls[0]?.[1] as object).sort()).toEqual([
      'confirm',
      'password',
    ]);

    expect(await within(region).findByText('Profile deletion scheduled')).toBeInTheDocument();
    expect(within(region).getByText('29/12/2026 05:30')).toBeInTheDocument();
    expect(within(region).getByText('28/01/2027 05:30')).toBeInTheDocument();
    expect(within(region).queryByRole('form', { name: 'Close profile' })).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    fireEvent.click(within(region).getByRole('button', { name: 'Continue to sign in' }));
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('gates on REAUTH_REQUIRED with the reauth dialog, rotates CSRF, refreshes the session and retries the deletion', async () => {
    let deletionAttempts = 0;
    vi.mocked(apiPost).mockImplementation((async (path: string, body: unknown) => {
      if (path === '/session/reauth') {
        if ((body as { password: string }).password === 'wrong password') {
          throw new ApiError({
            status: 401,
            code: 'INVALID_CREDENTIALS',
            message: 'The credentials are not valid.',
            requestId: 'req-reauth-401',
          });
        }
        return { csrfToken: 'csrf-reauthed', reauthenticatedUntil: '2026-12-29T01:15:00.000Z' };
      }
      if (path === '/profile/deletion') {
        deletionAttempts += 1;
        if (deletionAttempts <= 2) {
          throw new ApiError({
            status: 403,
            code: 'REAUTH_REQUIRED',
            message: 'Re-enter your password.',
            requestId: 'req-deletion-reauth',
          });
        }
        return DELETION;
      }
      throw new Error(`Unexpected POST ${path}`);
    }) as never);

    renderSection();
    const region = screen.getByRole('region', { name: 'Close profile' });
    fill('my current password', 'DELETE MY ACCOUNT');
    fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));

    let dialog = await screen.findByRole('dialog', {
      name: 'Confirm your password to close your profile',
    });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectNoA11yViolations(document.body);

    // Escape cancels the gate without retrying; the form values stay.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deletionAttempts).toBe(1);
    expect(within(region).getByLabelText('Account password')).toHaveValue('my current password');

    fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));
    dialog = await screen.findByRole('dialog', {
      name: 'Confirm your password to close your profile',
    });
    fireEvent.change(within(dialog).getByLabelText('Current password'), {
      target: { value: 'wrong password' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm and schedule deletion' }));
    expect(
      await within(dialog).findByText('Current password is not correct. Check it and try again.'),
    ).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Current password'), {
      target: { value: 'my current password' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm and schedule deletion' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/session/reauth', { password: 'my current password' }),
    );
    expect(getCsrfToken()).toBe('csrf-reauthed');
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(deletionAttempts).toBe(3));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await within(region).findByText('Profile deletion scheduled')).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledWith('/profile/deletion', {
      password: 'my current password',
      confirm: 'DELETE MY ACCOUNT',
    });
    const finalCall = vi.mocked(apiPost).mock.calls.at(-1);
    expect(finalCall?.[0]).toBe('/profile/deletion');
    expect(Object.keys(finalCall?.[1] as object).sort()).toEqual(['confirm', 'password']);
  });

  it('submits a short current password for the server to judge (the new-password length rule does not apply)', async () => {
    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The credentials are not valid.',
        requestId: 'req-delete-short',
      }),
    );
    renderSection();
    const region = screen.getByRole('region', { name: 'Close profile' });
    fill('short', 'DELETE MY ACCOUNT');
    fireEvent.click(within(region).getByRole('button', { name: 'Close my profile' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/profile/deletion', {
        password: 'short',
        confirm: 'DELETE MY ACCOUNT',
      }),
    );
    expect(
      await within(region).findByText('Current password is not correct. Check it and try again.'),
    ).toBeInTheDocument();
  });

  it('maps INVALID_CREDENTIALS, 422 fields and 429 Retry-After honestly', async () => {
    renderSection();
    const region = screen.getByRole('region', { name: 'Close profile' });
    const submit = within(region).getByRole('button', { name: 'Close my profile' });
    fill('wrong password', 'DELETE MY ACCOUNT');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The credentials are not valid.',
        requestId: 'req-delete-401',
      }),
    );
    fireEvent.click(submit);
    expect(
      await within(region).findByText('Current password is not correct. Check it and try again.'),
    ).toBeInTheDocument();
    expect(within(region).getByLabelText('Account password')).toHaveAttribute('aria-invalid', 'true');
    expect(within(region).queryByText('Could not schedule profile deletion')).not.toBeInTheDocument();

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-delete-422',
        fields: [
          { path: 'confirm', code: 'MUST_MATCH', message: 'Confirmation phrase does not match.' },
        ],
      }),
    );
    fireEvent.click(submit);
    expect(
      await within(region).findByText('Confirmation phrase does not match.'),
    ).toBeInTheDocument();
    expect(
      within(region).getByLabelText('Type DELETE MY ACCOUNT to confirm'),
    ).toHaveAttribute('aria-invalid', 'true');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-delete-429',
        retryAfterSeconds: 3600,
      }),
    );
    fireEvent.click(submit);
    const errorTitle = await within(region).findByText('Could not schedule profile deletion');
    const alert = errorTitle.closest('[role="alert"]');
    expect(alert).toHaveTextContent('Too many requests. Try again in 3600 seconds.');
    expect(alert).toHaveTextContent('Reference: req-delete-429');
    expect(within(region).queryByText('Profile deletion scheduled')).not.toBeInTheDocument();

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'DELETION_STATE_CONFLICT',
        message: 'Deletion state conflict.',
        requestId: 'req-delete-409',
      }),
    );
    fireEvent.click(submit);
    expect(
      await within(region).findByText('This profile already has a scheduled deletion.'),
    ).toBeInTheDocument();
  });
});
