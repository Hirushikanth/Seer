import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  apiPostDownload,
  getCsrfToken,
  setCsrfToken,
} from '../../../lib/api-client';
import type { User } from '../../../lib/types';
import { expectNoA11yViolations } from '../../../test/axe';
import { createTestQueryClient } from '../../../test/utils';
import SecurityScreen from './index';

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

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated' as const,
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
    csrfToken: 'csrf-1' as string | null,
    refresh: vi.fn(),
    signOut: vi.fn(),
  },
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
    status: mocks.session.status,
    user: mocks.session.user,
    csrfToken: mocks.session.csrfToken,
    pendingDeviceReset: null,
    reauthenticatedUntil: null,
    expiresAt: null,
    error: null,
    establishSession: vi.fn(),
    updateUser: vi.fn(),
    signOut: mocks.session.signOut,
    refresh: mocks.session.refresh,
  }),
}));

const SESSIONS = {
  items: [
    {
      id: 's1',
      current: true,
      createdAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-28T10:00:00.000Z',
      deviceName: null,
    },
    {
      id: 's2',
      current: false,
      createdAt: '2026-11-20T00:00:00.000Z',
      lastSeenAt: '2026-12-20T10:00:00.000Z',
      deviceName: 'Firefox on laptop',
    },
  ],
};

interface StubOptions {
  readonly sessions?: () => Promise<unknown>;
  readonly devices?: () => Promise<unknown>;
}

function stubApiGet(options: StubOptions = {}): void {
  vi.mocked(apiGet).mockImplementation(((path: string) => {
    if (path === '/sessions') return options.sessions?.() ?? Promise.resolve(SESSIONS);
    if (path === '/trusted-devices') {
      return options.devices?.() ?? Promise.resolve({ items: [] });
    }
    throw new Error(`Unexpected GET ${path}`);
  }) as unknown as typeof apiGet);
}

function renderSecurity() {
  window.history.replaceState(null, '', '/#/settings/security');
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <main>
        <SecurityScreen />
      </main>
    </QueryClientProvider>,
  );
}

async function renderLoaded(): Promise<void> {
  renderSecurity();
  await screen.findByRole('heading', { level: 1, name: 'Security' });
  await waitFor(() =>
    expect(screen.queryByText('Loading sessions…')).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(screen.queryByText('Loading trusted devices…')).not.toBeInTheDocument(),
  );
}

function fillPasswordChange(
  current: string,
  next: string,
  confirm: string = next,
): void {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), {
    target: { value: confirm },
  });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  vi.mocked(apiDelete).mockReset();
  vi.mocked(apiPostDownload).mockReset();
  stubApiGet();
  mocks.session.csrfToken = 'csrf-1';
  mocks.session.refresh.mockReset();
  mocks.session.refresh.mockResolvedValue(undefined);
  mocks.session.signOut.mockReset();
  mocks.session.signOut.mockResolvedValue(undefined);
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
});

describe('SecurityScreen layout and lists', () => {
  it('renders all sections, marks the current session, shows the honest empty trusted-devices state and an inert close-profile entry point', async () => {
    await renderLoaded();
    expect(screen.getByRole('heading', { level: 2, name: 'Change password' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Recovery codes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Active sessions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Trusted devices' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Export data' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Close profile' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to settings' })).toHaveAttribute(
      'href',
      '#/settings',
    );
    expect(apiGet).toHaveBeenCalledWith('/sessions');
    expect(apiGet).toHaveBeenCalledWith('/trusted-devices');

    const sessionsRegion = screen.getByRole('region', { name: 'Active sessions' });
    const currentSession = within(sessionsRegion).getByRole('article', { name: 'This session' });
    expect(within(currentSession).getByText('Current session')).toBeInTheDocument();
    expect(currentSession).toHaveTextContent('Created 01/12/2026 05:30 · Last seen 28/12/2026 15:30');
    expect(
      within(currentSession).getByRole('button', { name: 'Revoke current session' }),
    ).toBeInTheDocument();
    const otherSession = within(sessionsRegion).getByRole('article', {
      name: 'Firefox on laptop',
    });
    expect(within(otherSession).queryByText('Current session')).not.toBeInTheDocument();
    expect(
      within(otherSession).getByRole('button', { name: 'Revoke session Firefox on laptop' }),
    ).toBeInTheDocument();

    const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
    expect(within(devicesRegion).getByRole('heading', { name: 'No trusted devices yet' })).toBeInTheDocument();
    expect(devicesRegion).toHaveTextContent('Remembering a device is not available yet');
    expect(within(devicesRegion).queryByRole('list')).not.toBeInTheDocument();

    const closeRegion = screen.getByRole('region', { name: 'Close profile' });
    expect(closeRegion).toHaveTextContent('30-day grace period');
    expect(closeRegion).toHaveTextContent('Data is never partially erased.');
    expect(closeRegion).toHaveTextContent('Not available yet');
    expect(closeRegion).toHaveTextContent('later update');
    expect(within(closeRegion).queryByRole('button')).not.toBeInTheDocument();

    await expectNoA11yViolations(document.body);
  });

  it('shows loading and error states with retry for sessions and trusted devices', async () => {
    let pending = true;
    let fail = true;
    stubApiGet({
      sessions: () => {
        if (pending) return new Promise(() => undefined);
        if (fail) {
          return Promise.reject(
            new ApiError({
              status: 503,
              code: 'SERVICE_UNAVAILABLE',
              message: 'Try again shortly.',
              requestId: 'req-sessions-503',
            }),
          );
        }
        return Promise.resolve({ items: [] });
      },
      devices: () => {
        if (pending) return new Promise(() => undefined);
        if (fail) {
          return Promise.reject(
            new ApiError({
              status: 503,
              code: 'SERVICE_UNAVAILABLE',
              message: 'Try again shortly.',
              requestId: 'req-devices-503',
            }),
          );
        }
        return Promise.resolve({ items: [] });
      },
    });
    const first = renderSecurity();
    expect(await screen.findByText('Loading sessions…')).toBeInTheDocument();
    expect(screen.getByText('Loading trusted devices…')).toBeInTheDocument();
    first.unmount();

    pending = false;
    renderSecurity();
    expect(await screen.findByText('Could not load sessions')).toBeInTheDocument();
    expect(screen.getByText('Could not load trusted devices')).toBeInTheDocument();
    expect(screen.getAllByText('Reference: req-sessions-503').length).toBeGreaterThan(0);
    fail = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
    expect(await screen.findByRole('heading', { name: 'No active sessions' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'No trusted devices yet' }),
    ).toBeInTheDocument();
  });

  it('lists trusted devices when the API returns them and revokes a device', async () => {
    stubApiGet({
      devices: () =>
        Promise.resolve({
          items: [
            {
              id: 'dev1',
              name: 'Pixel 9',
              platform: 'Android',
              current: true,
              lastUsedAt: '2026-12-20T00:00:00.000Z',
              expiresAt: '2027-03-20T00:00:00.000Z',
            },
          ],
        }),
    });
    vi.mocked(apiDelete).mockResolvedValue(undefined as never);
    await renderLoaded();
    const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
    const device = within(devicesRegion).getByRole('article', { name: 'Pixel 9' });
    expect(within(device).getByText('Current device')).toBeInTheDocument();
    expect(device).toHaveTextContent(
      'Android · Last used 20/12/2026 05:30 · Expires 20/03/2027 05:30',
    );
    fireEvent.click(within(device).getByRole('button', { name: 'Revoke trusted device Pixel 9' }));
    await waitFor(() =>
      expect(apiDelete).toHaveBeenCalledWith('/trusted-devices/dev1'),
    );
    expect(await screen.findByText('Trusted device revoked: Pixel 9.')).toBeInTheDocument();
  });
});

describe('SecurityScreen password change', () => {
  it('validates client-side, posts the change, rotates CSRF, shows new recovery codes once and confirms completion', async () => {
    vi.mocked(apiPost).mockResolvedValue({
      csrfToken: 'csrf-rotated',
      recoveryCodes: CODES,
    } as never);
    await renderLoaded();
    const submit = screen.getByRole('button', { name: 'Change password' });
    fireEvent.click(submit);
    expect(screen.getAllByText('This field is required.')).toHaveLength(3);
    expect(apiPost).not.toHaveBeenCalled();

    fillPasswordChange('old password', 'alice is in this password', 'different');
    fireEvent.click(submit);
    expect(screen.getByText('Password must not contain the username')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toHaveAttribute('aria-invalid', 'true');
    expect(apiPost).not.toHaveBeenCalled();

    fillPasswordChange('old password', 'correct horse battery staple');
    fireEvent.click(submit);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/security/password', {
        currentPassword: 'old password',
        newPassword: 'correct horse battery staple',
      }),
    );
    expect(getCsrfToken()).toBe('csrf-rotated');
    expect(mocks.session.refresh).toHaveBeenCalledTimes(1);

    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByRole('alert')).toHaveTextContent('shown once and stored nowhere else');
    await expectNoA11yViolations(document.body);

    const done = screen.getByRole('button', { name: 'Done' });
    expect(done).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(done);
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(screen.getByLabelText('New password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm new password')).toHaveValue('');
    await expectNoA11yViolations(document.body);
  });

  it('maps INVALID_CREDENTIALS and 422 fields to inputs, and shows 429 Retry-After messaging', async () => {
    await renderLoaded();
    const submit = screen.getByRole('button', { name: 'Change password' });
    fillPasswordChange('wrong password', 'correct horse battery staple');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The credentials are not valid.',
        requestId: 'req-pw-401',
      }),
    );
    fireEvent.click(submit);
    expect(
      await screen.findByText('Current password is not correct. Check it and try again.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toHaveAttribute('aria-invalid', 'true');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-pw-422',
        fields: [
          { path: 'newPassword', code: 'PASSWORD_TOO_COMMON', message: 'Password does not meet the requirements.' },
        ],
      }),
    );
    fireEvent.click(submit);
    expect(await screen.findByText('Password does not meet the requirements.')).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Could not change password')).not.toBeInTheDocument();

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-pw-429',
        retryAfterSeconds: 45,
      }),
    );
    fireEvent.click(submit);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not change password');
    expect(alert).toHaveTextContent('Too many requests. Try again in 45 seconds.');
    expect(alert).toHaveTextContent('Reference: req-pw-429');
  });
});

describe('SecurityScreen recovery codes regeneration', () => {
  it('asks for the current password in a danger-zone dialog, traps focus, shows codes once and confirms', async () => {
    vi.mocked(apiPost).mockResolvedValue({ recoveryCodes: CODES } as never);
    await renderLoaded();
    const trigger = screen.getByRole('button', { name: 'Regenerate recovery codes' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate recovery codes?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectNoA11yViolations(document.body);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate codes' }));
    expect(within(dialog).getByText('This field is required.')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Current password'), {
      target: { value: 'my current password' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate codes' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/security/recovery-codes', {
        password: 'my current password',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText(/These 10 new recovery codes replace every previous code/)).toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Recovery codes regenerated.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Regenerate recovery codes' }),
    ).toBeInTheDocument();
  });

  it('keeps the dialog open with a 429 Retry-After message and maps a wrong password to the field', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate recovery codes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regenerate recovery codes?' });
    fireEvent.change(within(dialog).getByLabelText('Current password'), {
      target: { value: 'my current password' },
    });
    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-regen-429',
        retryAfterSeconds: 30,
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate codes' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Could not regenerate recovery codes');
    expect(alert).toHaveTextContent('Too many requests. Try again in 30 seconds.');
    expect(alert).toHaveTextContent('Reference: req-regen-429');
    expect(screen.getByRole('dialog', { name: 'Regenerate recovery codes?' })).toBeInTheDocument();

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The credentials are not valid.',
        requestId: 'req-regen-401',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate codes' }));
    expect(
      await within(dialog).findByText('Current password is not correct. Check it and try again.'),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('SecurityScreen session revocation', () => {
  it('revokes another session and signs out when the current session is revoked', async () => {
    vi.mocked(apiDelete).mockResolvedValue(undefined as never);
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke session Firefox on laptop' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/sessions/s2'));
    expect(await screen.findByText('Session revoked.')).toBeInTheDocument();
    expect(mocks.session.signOut).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke current session' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/sessions/s1'));
    await waitFor(() => expect(mocks.session.signOut).toHaveBeenCalledTimes(1));
  });

  it('shows Retry-After messaging when revoking a session is rate limited', async () => {
    vi.mocked(apiDelete).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-revoke-429',
        retryAfterSeconds: 30,
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke session Firefox on laptop' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not revoke session');
    expect(alert).toHaveTextContent('Too many requests. Try again in 30 seconds.');
    expect(alert).toHaveTextContent('Reference: req-revoke-429');
    expect(mocks.session.signOut).not.toHaveBeenCalled();
  });
});

describe('SecurityScreen export data', () => {
  function stubObjectUrls(): { restore: () => void; create: ReturnType<typeof vi.fn>; revoke: ReturnType<typeof vi.fn>; click: ReturnType<typeof vi.spyOn> } {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const create = vi.fn(() => 'blob:seer-export');
    const revoke = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: create, configurable: true, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revoke, configurable: true, writable: true });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    return {
      create,
      revoke,
      click,
      restore: () => {
        click.mockRestore();
        if (originalCreate === undefined) {
          delete (URL as unknown as Record<string, unknown>)['createObjectURL'];
        } else {
          Object.defineProperty(URL, 'createObjectURL', { value: originalCreate, configurable: true, writable: true });
        }
        if (originalRevoke === undefined) {
          delete (URL as unknown as Record<string, unknown>)['revokeObjectURL'];
        } else {
          Object.defineProperty(URL, 'revokeObjectURL', { value: originalRevoke, configurable: true, writable: true });
        }
      },
    };
  }

  it('wires the selected format to POST /profile/export and starts a download with the Content-Disposition filename', async () => {
    const stubs = stubObjectUrls();
    try {
      vi.mocked(apiPostDownload).mockResolvedValue({
        blob: new Blob(['zip']),
        filename: 'seer-account.zip',
        contentType: 'application/zip',
      } as never);
      await renderLoaded();
      expect(screen.getByText(/payee, notes and tags are free text/i)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'csv' } });
      fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
      await waitFor(() =>
        expect(apiPostDownload).toHaveBeenCalledWith('/profile/export', { format: 'csv' }),
      );
      expect(stubs.create).toHaveBeenCalledTimes(1);
      expect(stubs.click).toHaveBeenCalledTimes(1);
      expect(stubs.revoke).toHaveBeenCalledTimes(1);
      expect(await screen.findByText('Export download started: seer-account.zip.')).toBeInTheDocument();
    } finally {
      stubs.restore();
    }
  });

  it('shows 429 Retry-After messaging and reports when the browser cannot start a download', async () => {
    vi.mocked(apiPostDownload).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-export-429',
        retryAfterSeconds: 60,
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    await waitFor(() =>
      expect(apiPostDownload).toHaveBeenCalledWith('/profile/export', { format: 'json' }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not export your data');
    expect(alert).toHaveTextContent('Too many requests. Try again in 60 seconds.');
    expect(alert).toHaveTextContent('Reference: req-export-429');

    // jsdom cannot perform a real download; without createObjectURL the screen reports honestly
    // instead of pretending the download succeeded. Request wiring is covered above.
    const originalCreate = URL.createObjectURL;
    Object.defineProperty(URL, 'createObjectURL', { value: undefined, configurable: true, writable: true });
    try {
      vi.mocked(apiPostDownload).mockResolvedValueOnce({
        blob: new Blob(['{}']),
        filename: 'seer-export.json',
        contentType: 'application/json',
      } as never);
      fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
      expect(
        await screen.findByText(
          'Your export (seer-export.json) is ready, but this browser could not start the download.',
        ),
      ).toBeInTheDocument();
    } finally {
      if (originalCreate === undefined) {
        delete (URL as unknown as Record<string, unknown>)['createObjectURL'];
      } else {
        Object.defineProperty(URL, 'createObjectURL', { value: originalCreate, configurable: true, writable: true });
      }
    }
  });
});
