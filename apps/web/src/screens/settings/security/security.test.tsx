import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

function noResetRequest(): Promise<unknown> {
  return Promise.reject(
    new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'No device reset request exists.',
      requestId: 'req-reset-404',
    }),
  );
}

interface StubOptions {
  readonly sessions?: () => Promise<unknown>;
  readonly devices?: () => Promise<unknown>;
  readonly deviceReset?: () => Promise<unknown>;
}

function stubApiGet(options: StubOptions = {}): void {
  vi.mocked(apiGet).mockImplementation(((path: string) => {
    if (path === '/sessions') return options.sessions?.() ?? Promise.resolve(SESSIONS);
    if (path === '/trusted-devices') {
      return options.devices?.() ?? Promise.resolve({ items: [] });
    }
    if (path === '/auth/device-reset') {
      return options.deviceReset?.() ?? noResetRequest();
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

const MAC_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

let originalUserAgent: PropertyDescriptor | undefined;

beforeEach(() => {
  // Pin the browser platform so Platform prefills and reset values do not depend on the host OS.
  originalUserAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: MAC_USER_AGENT, configurable: true });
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

afterEach(() => {
  if (originalUserAgent) {
    Object.defineProperty(navigator, 'userAgent', originalUserAgent);
  } else {
    delete (navigator as unknown as Record<string, unknown>)['userAgent'];
  }
  originalUserAgent = undefined;
});

describe('SecurityScreen layout and lists', () => {
  it('renders all sections, marks the current session, shows the trusted-device form/empty state, the device-reset status and the real close-profile flow', async () => {
    await renderLoaded();
    expect(screen.getByRole('heading', { level: 2, name: 'Change password' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Recovery codes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Active sessions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Trusted devices' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Password reset from a trusted device' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Export data' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Close profile' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to settings' })).toHaveAttribute(
      'href',
      '#/settings',
    );
    expect(apiGet).toHaveBeenCalledWith('/sessions');
    expect(apiGet).toHaveBeenCalledWith('/trusted-devices');
    expect(apiGet).toHaveBeenCalledWith('/auth/device-reset', { skipSessionEvents: true });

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
    expect(devicesRegion).toHaveTextContent(
      'Use Remember this device above to trust this browser for password recovery.',
    );
    expect(within(devicesRegion).queryByRole('list')).not.toBeInTheDocument();
    expect(within(devicesRegion).getByRole('form', { name: 'Remember this device' })).toBeInTheDocument();
    expect(within(devicesRegion).getByLabelText('Device name')).toBeInTheDocument();
    expect(within(devicesRegion).getByLabelText('Platform')).toHaveValue('macOS');

    const resetRegion = screen.getByRole('region', {
      name: 'Password reset from a trusted device',
    });
    expect(resetRegion).toHaveTextContent('Device trust required');
    expect(resetRegion).toHaveTextContent('No password reset has been requested');
    expect(
      within(resetRegion).getByRole('button', { name: 'Request password reset' }),
    ).toBeDisabled();

    const closeRegion = screen.getByRole('region', { name: 'Close profile' });
    expect(closeRegion).toHaveTextContent('30-day grace period');
    expect(closeRegion).toHaveTextContent('Data is never partially erased.');
    expect(within(closeRegion).getByRole('form', { name: 'Close profile' })).toBeInTheDocument();
    expect(within(closeRegion).getByLabelText('Account password')).toBeInTheDocument();
    expect(
      within(closeRegion).getByLabelText('Type DELETE MY ACCOUNT to confirm'),
    ).toBeInTheDocument();
    expect(within(closeRegion).getByRole('button', { name: 'Close my profile' })).toBeInTheDocument();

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

  it('lists trusted devices when the API returns them, confirms before revoking, and shows revoke errors in the dialog', async () => {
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

    const trigger = within(device).getByRole('button', { name: 'Revoke trusted device Pixel 9' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Revoke trusted device?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectNoA11yViolations(document.body);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiDelete).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();

    // Escape also cancels the dialog without revoking.
    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Revoke trusted device?' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiDelete).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const confirmDialog = await screen.findByRole('dialog', { name: 'Revoke trusted device?' });
    vi.mocked(apiDelete).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-device-revoke-429',
        retryAfterSeconds: 20,
      }),
    );
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Revoke device' }));
    const errorAlert = await within(confirmDialog).findByRole('alert');
    expect(errorAlert).toHaveTextContent('Could not revoke trusted device');
    expect(errorAlert).toHaveTextContent('Too many requests. Try again in 20 seconds.');
    expect(errorAlert).toHaveTextContent('Reference: req-device-revoke-429');
    expect(confirmDialog).toBeInTheDocument();

    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Revoke device' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/trusted-devices/dev1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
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
    const passwordRegion = screen.getByRole('region', { name: 'Change password' });
    expect(within(passwordRegion).getByRole('alert')).toHaveTextContent(
      'shown once and stored nowhere else',
    );
    await expectNoA11yViolations(document.body);

    const done = within(passwordRegion).getByRole('button', { name: 'Done' });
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
    const passwordRegion = screen.getByRole('region', { name: 'Change password' });
    const alert = await within(passwordRegion).findByRole('alert');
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
    const sessionsRegion = screen.getByRole('region', { name: 'Active sessions' });
    const alert = await within(sessionsRegion).findByRole('alert');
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
    const exportRegion = screen.getByRole('region', { name: 'Export data' });
    const alert = await within(exportRegion).findByRole('alert');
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

describe('SecurityScreen trusted-device creation', () => {
  const DEVICE = {
    id: 'dev-new',
    name: 'Home laptop',
    platform: 'Ubuntu Linux',
    current: true,
    lastUsedAt: '2026-12-29T00:00:00.000Z',
    expiresAt: '2027-03-29T00:00:00.000Z',
  };

  it('prefills the platform from this browser and edits it client-side', async () => {
    const original = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36',
      configurable: true,
    });
    try {
      await renderLoaded();
      const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
      const platform = within(devicesRegion).getByLabelText('Platform');
      expect(platform).toHaveValue('Android');
      fireEvent.change(platform, { target: { value: 'My custom platform' } });
      expect(platform).toHaveValue('My custom platform');
    } finally {
      Object.defineProperty(navigator, 'userAgent', { value: original, configurable: true });
    }
  });

  it('validates the name and platform lengths before calling the API', async () => {
    await renderLoaded();
    const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
    fireEvent.change(within(devicesRegion).getByLabelText('Platform'), { target: { value: '' } });
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));
    expect(within(devicesRegion).getAllByText('This field is required.')).toHaveLength(2);
    expect(apiPost).not.toHaveBeenCalled();

    fireEvent.change(within(devicesRegion).getByLabelText('Device name'), {
      target: { value: 'x'.repeat(65) },
    });
    fireEvent.change(within(devicesRegion).getByLabelText('Platform'), {
      target: { value: 'y'.repeat(101) },
    });
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));
    expect(within(devicesRegion).getByText('Device name must be 1-64 characters.')).toBeInTheDocument();
    expect(within(devicesRegion).getByText('Platform must be 1-100 characters.')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('posts the exact DeviceCreate body, shows the notice, clears the form and refreshes the list', async () => {
    vi.mocked(apiPost).mockResolvedValue(DEVICE as never);
    await renderLoaded();
    const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
    fireEvent.change(within(devicesRegion).getByLabelText('Device name'), {
      target: { value: 'Home laptop' },
    });
    fireEvent.change(within(devicesRegion).getByLabelText('Platform'), {
      target: { value: 'Ubuntu Linux' },
    });
    const initialListCalls = vi
      .mocked(apiGet)
      .mock.calls.filter(([path]) => path === '/trusted-devices').length;
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/trusted-devices', {
        name: 'Home laptop',
        platform: 'Ubuntu Linux',
      }),
    );
    expect(vi.mocked(apiPost).mock.calls[0]).toHaveLength(2);
    expect(Object.keys(vi.mocked(apiPost).mock.calls[0]?.[1] as object).sort()).toEqual([
      'name',
      'platform',
    ]);
    expect(await within(devicesRegion).findByText('Trusted device remembered: Home laptop.')).toBeInTheDocument();
    expect(within(devicesRegion).getByLabelText('Device name')).toHaveValue('');
    expect(within(devicesRegion).getByLabelText('Platform')).toHaveValue('macOS');
    await waitFor(() =>
      expect(
        vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/trusted-devices').length,
      ).toBeGreaterThan(initialListCalls),
    );
    await expectNoA11yViolations(document.body);
  });

  it('gates on REAUTH_REQUIRED: re-enters the password in the reauth dialog, rotates CSRF, refreshes the session and retries the create', async () => {
    let createAttempts = 0;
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
      if (path === '/trusted-devices') {
        createAttempts += 1;
        if (createAttempts <= 2) {
          throw new ApiError({
            status: 403,
            code: 'REAUTH_REQUIRED',
            message: 'Re-enter your password.',
            requestId: 'req-reauth-required',
          });
        }
        return DEVICE;
      }
      throw new Error(`Unexpected POST ${path}`);
    }) as never);

    await renderLoaded();
    const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
    fireEvent.change(within(devicesRegion).getByLabelText('Device name'), {
      target: { value: 'Home laptop' },
    });
    fireEvent.change(within(devicesRegion).getByLabelText('Platform'), {
      target: { value: 'Ubuntu Linux' },
    });
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'Confirm your password to remember this device',
    });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectNoA11yViolations(document.body);

    // Cancelling the reauth gate does not retry the create and keeps the form values.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(createAttempts).toBe(1);
    expect(within(devicesRegion).getByLabelText('Device name')).toHaveValue('Home laptop');

    // Submit again: empty password validates locally, wrong password maps to the field.
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));
    const secondDialog = await screen.findByRole('dialog', {
      name: 'Confirm your password to remember this device',
    });
    fireEvent.click(within(secondDialog).getByRole('button', { name: 'Confirm and remember' }));
    expect(within(secondDialog).getByText('This field is required.')).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledTimes(2);

    fireEvent.change(within(secondDialog).getByLabelText('Current password'), {
      target: { value: 'wrong password' },
    });
    fireEvent.click(within(secondDialog).getByRole('button', { name: 'Confirm and remember' }));
    expect(
      await within(secondDialog).findByText(
        'Current password is not correct. Check it and try again.',
      ),
    ).toBeInTheDocument();
    expect(secondDialog).toBeInTheDocument();

    fireEvent.change(within(secondDialog).getByLabelText('Current password'), {
      target: { value: 'my current password' },
    });
    fireEvent.click(within(secondDialog).getByRole('button', { name: 'Confirm and remember' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/session/reauth', { password: 'my current password' }),
    );
    await waitFor(() => expect(mocks.session.refresh).toHaveBeenCalledTimes(1));
    expect(getCsrfToken()).toBe('csrf-reauthed');
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/trusted-devices', {
        name: 'Home laptop',
        platform: 'Ubuntu Linux',
      }),
    );
    expect(createAttempts).toBe(3);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(
      await within(devicesRegion).findByText('Trusted device remembered: Home laptop.'),
    ).toBeInTheDocument();
  });

  it('maps 422 field errors and shows 429 Retry-After copy with the reference', async () => {
    await renderLoaded();
    const devicesRegion = screen.getByRole('region', { name: 'Trusted devices' });
    fireEvent.change(within(devicesRegion).getByLabelText('Device name'), {
      target: { value: 'Home laptop' },
    });
    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-device-422',
        fields: [
          { path: 'name', code: 'TOO_LONG', message: 'Device name is too long.' },
          { path: 'platform', code: 'INVALID', message: 'Platform is not allowed.' },
        ],
      }),
    );
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));
    expect(await within(devicesRegion).findByText('Device name is too long.')).toBeInTheDocument();
    expect(within(devicesRegion).getByText('Platform is not allowed.')).toBeInTheDocument();
    expect(within(devicesRegion).getByLabelText('Device name')).toHaveAttribute('aria-invalid', 'true');
    expect(within(devicesRegion).queryByText('Could not remember this device')).not.toBeInTheDocument();

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-device-429',
        retryAfterSeconds: 120,
      }),
    );
    fireEvent.click(within(devicesRegion).getByRole('button', { name: 'Remember this device' }));
    const alert = await within(devicesRegion).findByRole('alert');
    expect(alert).toHaveTextContent('Could not remember this device');
    expect(alert).toHaveTextContent('Too many requests. Try again in 120 seconds.');
    expect(alert).toHaveTextContent('Reference: req-device-429');
  });
});
