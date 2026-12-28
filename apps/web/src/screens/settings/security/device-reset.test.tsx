import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  getCsrfToken,
  setCsrfToken,
} from '../../../lib/api-client';
import type { Device, DeviceReset, User } from '../../../lib/types';
import { expectNoA11yViolations } from '../../../test/axe';
import { createTestQueryClient } from '../../../test/utils';
import { DeviceResetSection } from './DeviceResetSection';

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

const CURRENT_DEVICE: Device = {
  id: 'dev1',
  name: 'Home laptop',
  platform: 'macOS',
  current: true,
  lastUsedAt: '2026-12-20T00:00:00.000Z',
  expiresAt: '2027-03-20T00:00:00.000Z',
};

const PENDING_RESET: DeviceReset = {
  status: 'PENDING',
  requestedAt: '2026-12-01T00:00:00.000Z',
  effectiveAt: '2030-01-03T00:00:00.000Z',
  expiresAt: '2030-01-10T00:00:00.000Z',
};

function resetNotFound(): Promise<unknown> {
  return Promise.reject(
    new ApiError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'No device reset request exists.',
      requestId: 'req-reset-404',
    }),
  );
}

function resetNoDevice(): Promise<unknown> {
  return Promise.reject(
    new ApiError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Device authentication is required.',
      requestId: 'req-reset-401',
    }),
  );
}

interface StubOptions {
  readonly devices?: readonly Device[];
  readonly reset?: () => Promise<unknown>;
}

function stubGet(options: StubOptions = {}): void {
  vi.mocked(apiGet).mockImplementation(((path: string) => {
    if (path === '/trusted-devices') return Promise.resolve({ items: options.devices ?? [] });
    if (path === '/auth/device-reset') {
      return options.reset?.() ?? resetNotFound();
    }
    throw new Error(`Unexpected GET ${path}`);
  }) as unknown as typeof apiGet);
}

function renderSection() {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <main>
        <DeviceResetSection />
      </main>
    </QueryClientProvider>,
  );
}

async function renderLoaded(): Promise<HTMLElement> {
  renderSection();
  const region = await screen.findByRole('region', {
    name: 'Password reset from a trusted device',
  });
  await waitFor(() =>
    expect(within(region).queryByText('Loading reset status…')).not.toBeInTheDocument(),
  );
  return region;
}

async function openPendingReset(region: HTMLElement): Promise<void> {
  await waitFor(() => expect(within(region).getByText('Pending')).toBeInTheDocument());
  expect(within(region).getByRole('button', { name: 'Cancel pending reset' })).toBeInTheDocument();
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  vi.mocked(apiDelete).mockReset();
  mocks.refresh.mockReset();
  mocks.refresh.mockResolvedValue(undefined);
  mocks.signOut.mockReset();
  mocks.signOut.mockResolvedValue(undefined);
  setCsrfToken(null);
  stubGet();
});

describe('DeviceResetSection status and request', () => {
  it('explains that device trust is required when the browser has no device cookie', async () => {
    stubGet({ devices: [], reset: resetNoDevice });
    const region = await renderLoaded();
    expect(within(region).getByText('Device trust required')).toBeInTheDocument();
    expect(
      within(region).getByText(
        'This browser is not a trusted device. Remember this device in the Trusted devices section before requesting a password reset.',
      ),
    ).toBeInTheDocument();
    expect(
      within(region).getByText(
        'This browser has no trusted-device cookie, so there is no reset status to show.',
      ),
    ).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Request password reset' })).toBeDisabled();
    expect(within(region).queryByRole('button', { name: 'Cancel pending reset' })).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('requests a reset without a body, shows the notice, updates the status and refreshes the session', async () => {
    stubGet({ devices: [CURRENT_DEVICE] });
    vi.mocked(apiPost).mockResolvedValue(PENDING_RESET as never);
    const region = await renderLoaded();
    expect(within(region).getByText('No password reset has been requested from a trusted device.')).toBeInTheDocument();
    const request = within(region).getByRole('button', { name: 'Request password reset' });
    expect(request).toBeEnabled();
    fireEvent.click(request);

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/auth/device-reset', undefined, {
        skipSessionEvents: true,
      }),
    );
    expect(vi.mocked(apiPost).mock.calls[0]).toHaveLength(3);
    expect(vi.mocked(apiPost).mock.calls[0]?.[1]).toBeUndefined();
    expect(
      await within(region).findByText(
        'Password reset requested. It becomes effective at 03/01/2030 05:30.',
      ),
    ).toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    await openPendingReset(region);
    expect(within(region).getByText('01/12/2026 05:30')).toBeInTheDocument();
    expect(within(region).getByText(/^03\/01\/2030 05:30/)).toBeInTheDocument();
    expect(within(region).getByText('10/01/2030 05:30')).toBeInTheDocument();
    expect(within(region).getByText(/A reset request is already pending/)).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Request password reset' })).toBeDisabled();
    expect(within(region).getByRole('form', { name: 'Complete password reset' })).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('maps request errors honestly: device trust, RESET_ALREADY_PENDING and 429 Retry-After', async () => {
    stubGet({ devices: [CURRENT_DEVICE] });
    const region = await renderLoaded();
    const request = within(region).getByRole('button', { name: 'Request password reset' });

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Device authentication is required.',
        requestId: 'req-reset-req-401',
      }),
    );
    fireEvent.click(request);
    let alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('Could not request a password reset');
    expect(alert).toHaveTextContent(
      'This browser is not a trusted device. Remember this device in the Trusted devices section before requesting a password reset.',
    );
    expect(alert).toHaveTextContent('Reference: req-reset-req-401');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'RESET_ALREADY_PENDING',
        message: 'A reset request already exists.',
        requestId: 'req-reset-req-409',
      }),
    );
    fireEvent.click(request);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent(
      'A reset request is already pending. Refresh the status to see it.',
    );

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-reset-req-429',
        retryAfterSeconds: 90,
      }),
    );
    fireEvent.click(request);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 90 seconds.');
    expect(alert).toHaveTextContent('Reference: req-reset-req-429');
  });

  it('shows loading, error and retry for the reset status query', async () => {
    let pending = true;
    let fail = true;
    stubGet({
      devices: [CURRENT_DEVICE],
      reset: () => {
        if (pending) return new Promise(() => undefined);
        if (fail) {
          return Promise.reject(
            new ApiError({
              status: 503,
              code: 'SERVICE_UNAVAILABLE',
              message: 'Try again shortly.',
              requestId: 'req-reset-503',
            }),
          );
        }
        return Promise.resolve(PENDING_RESET);
      },
    });
    const first = renderSection();
    expect(await screen.findByText('Loading reset status…')).toBeInTheDocument();
    first.unmount();

    pending = false;
    renderSection();
    const region = await screen.findByRole('region', {
      name: 'Password reset from a trusted device',
    });
    expect(await within(region).findByText('Could not load reset status')).toBeInTheDocument();
    expect(within(region).getByText('Reference: req-reset-503')).toBeInTheDocument();
    fail = false;
    fireEvent.click(within(region).getByRole('button', { name: 'Try again' }));
    await openPendingReset(region);
  });

  it('allows a new request when the latest request is expired or cancelled', async () => {
    stubGet({
      devices: [CURRENT_DEVICE],
      reset: () => Promise.resolve({ ...PENDING_RESET, status: 'EXPIRED' }),
    });
    vi.mocked(apiPost).mockResolvedValue(PENDING_RESET as never);
    const region = await renderLoaded();
    await waitFor(() => expect(within(region).getByText('Expired')).toBeInTheDocument());
    expect(within(region).getByRole('button', { name: 'Request password reset' })).toBeEnabled();
  });
});

describe('DeviceResetSection cancel flow', () => {
  it('cancels a pending reset through the reauth gate and refreshes the session', async () => {
    stubGet({ devices: [CURRENT_DEVICE], reset: () => Promise.resolve(PENDING_RESET) });
    vi.mocked(apiDelete)
      .mockRejectedValueOnce(
        new ApiError({
          status: 403,
          code: 'REAUTH_REQUIRED',
          message: 'Re-enter your password.',
          requestId: 'req-cancel-reauth',
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          status: 403,
          code: 'REAUTH_REQUIRED',
          message: 'Re-enter your password.',
          requestId: 'req-cancel-reauth-2',
        }),
      )
      .mockResolvedValue(undefined as never);
    vi.mocked(apiPost).mockResolvedValue({
      csrfToken: 'csrf-reauthed',
      reauthenticatedUntil: '2026-12-29T01:15:00.000Z',
    } as never);

    const region = await renderLoaded();
    await openPendingReset(region);
    fireEvent.click(within(region).getByRole('button', { name: 'Cancel pending reset' }));
    let dialog = await screen.findByRole('dialog', {
      name: 'Confirm your password to cancel the reset',
    });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectNoA11yViolations(document.body);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiDelete).toHaveBeenCalledTimes(1);

    fireEvent.click(within(region).getByRole('button', { name: 'Cancel pending reset' }));
    dialog = await screen.findByRole('dialog', {
      name: 'Confirm your password to cancel the reset',
    });
    fireEvent.change(within(dialog).getByLabelText('Current password'), {
      target: { value: 'my current password' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm and cancel reset' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/session/reauth', { password: 'my current password' }),
    );
    expect(getCsrfToken()).toBe('csrf-reauthed');
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/device-reset'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(
      await within(region).findByText('Pending password reset cancelled.'),
    ).toBeInTheDocument();
    expect(await within(region).findByText('Cancelled')).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Cancel pending reset' })).not.toBeInTheDocument();
    expect(within(region).queryByRole('form', { name: 'Complete password reset' })).not.toBeInTheDocument();
    // One refresh after reauth, one after cancellation.
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('surfaces RESET_CANCEL_DENIED, RESET_NOT_PENDING and 429 Retry-After honestly', async () => {
    stubGet({ devices: [CURRENT_DEVICE], reset: () => Promise.resolve(PENDING_RESET) });
    const region = await renderLoaded();
    await openPendingReset(region);
    const cancel = within(region).getByRole('button', { name: 'Cancel pending reset' });

    vi.mocked(apiDelete).mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'RESET_CANCEL_DENIED',
        message: 'Session is too new.',
        requestId: 'req-cancel-denied',
      }),
    );
    fireEvent.click(cancel);
    let alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('Could not cancel the pending reset');
    expect(alert).toHaveTextContent(
      'This session was created after the reset request, so it cannot cancel it. Sign in with your password or use a recovery code to cancel the reset.',
    );
    expect(alert).toHaveTextContent('Reference: req-cancel-denied');
    expect(within(region).getByText('Pending')).toBeInTheDocument();

    vi.mocked(apiDelete).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'RESET_NOT_PENDING',
        message: 'There is no pending reset.',
        requestId: 'req-cancel-not-pending',
      }),
    );
    fireEvent.click(cancel);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('There is no pending reset request to cancel.');
    expect(alert).toHaveTextContent('Reference: req-cancel-not-pending');

    vi.mocked(apiDelete).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-cancel-429',
        retryAfterSeconds: 15,
      }),
    );
    fireEvent.click(cancel);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 15 seconds.');
    expect(alert).toHaveTextContent('Reference: req-cancel-429');
  });
});

describe('DeviceResetSection complete flow', () => {
  function fillResetPassword(password: string, confirm: string = password): void {
    fireEvent.change(screen.getByLabelText('New password for device reset'), {
      target: { value: password },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password for device reset'), {
      target: { value: confirm },
    });
  }

  it('validates the password rules and confirmation before calling the API', async () => {
    stubGet({ devices: [CURRENT_DEVICE], reset: () => Promise.resolve(PENDING_RESET) });
    const region = await renderLoaded();
    await openPendingReset(region);
    const submit = within(region).getByRole('button', { name: 'Set new password' });

    fireEvent.click(submit);
    expect(within(region).getAllByText('This field is required.')).toHaveLength(2);
    expect(apiPost).not.toHaveBeenCalled();

    fillResetPassword('short');
    fireEvent.click(submit);
    expect(
      within(region).getByText('Password must be 15-64 Unicode code points'),
    ).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    fillResetPassword('alice long enough password', 'different password value');
    fireEvent.click(submit);
    expect(within(region).getByText('Password must not contain the username')).toBeInTheDocument();
    expect(within(region).getByText('Passwords do not match.')).toBeInTheDocument();
    expect(within(region).getByLabelText('New password for device reset')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('completes the reset, shows the fresh recovery codes once and signs out after acknowledgement', async () => {
    stubGet({ devices: [CURRENT_DEVICE], reset: () => Promise.resolve(PENDING_RESET) });
    vi.mocked(apiPost).mockResolvedValue({ recoveryCodes: CODES } as never);
    const region = await renderLoaded();
    await openPendingReset(region);
    fillResetPassword('correct horse battery staple');
    fireEvent.click(within(region).getByRole('button', { name: 'Set new password' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/auth/device-reset/complete',
        { newPassword: 'correct horse battery staple' },
        { skipSessionEvents: true },
      ),
    );
    expect(vi.mocked(apiPost).mock.calls[0]).toHaveLength(3);
    expect(Object.keys(vi.mocked(apiPost).mock.calls[0]?.[1] as object)).toEqual(['newPassword']);
    expect(
      await within(region).findByText(/Your password was reset from the trusted device/),
    ).toBeInTheDocument();
    const list = within(region).getByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(within(region).getByText('Completed')).toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    const continueButton = within(region).getByRole('button', { name: 'Continue to sign in' });
    expect(continueButton).toBeDisabled();
    fireEvent.click(within(region).getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(continueButton);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('maps the full completion error matrix honestly', async () => {
    stubGet({ devices: [CURRENT_DEVICE], reset: () => Promise.resolve(PENDING_RESET) });
    const region = await renderLoaded();
    await openPendingReset(region);
    fillResetPassword('correct horse battery staple');
    const submit = within(region).getByRole('button', { name: 'Set new password' });

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 403,
        code: 'DEVICE_MISMATCH',
        message: 'Wrong device.',
        requestId: 'req-complete-mismatch',
      }),
    );
    fireEvent.click(submit);
    let alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('Could not complete password reset');
    expect(alert).toHaveTextContent(
      'This browser is not the trusted device that requested the reset. Complete the reset from that device, or cancel it from another signed-in session.',
    );
    expect(alert).toHaveTextContent('Reference: req-complete-mismatch');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'RESET_NOT_READY',
        message: 'Too early.',
        requestId: 'req-complete-not-ready',
      }),
    );
    fireEvent.click(submit);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent(
      /This reset is not ready yet\. It becomes effective at 03\/01\/2030 05:30 \(in about \d+ days?\)\. Try again then\./,
    );
    expect(alert).toHaveTextContent('Reference: req-complete-not-ready');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'RESET_EXPIRED',
        message: 'Expired.',
        requestId: 'req-complete-expired',
      }),
    );
    fireEvent.click(submit);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This reset request has expired. Request a new one from a trusted device.',
    );

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'RESET_NOT_PENDING',
        message: 'No open request.',
        requestId: 'req-complete-not-pending',
      }),
    );
    fireEvent.click(submit);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('There is no open reset request to do that.');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Device authentication is required.',
        requestId: 'req-complete-401',
      }),
    );
    fireEvent.click(submit);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This browser is not a trusted device. Remember this device in the Trusted devices section before requesting a password reset.',
    );

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 423,
        code: 'PROFILE_SUSPENDED',
        message: 'The profile is suspended.',
        requestId: 'req-complete-423',
      }),
    );
    fireEvent.click(submit);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This account is closed because the deletion grace period ended. Signing in and password reset are no longer possible.',
    );

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-complete-429',
        retryAfterSeconds: 300,
      }),
    );
    fireEvent.click(submit);
    alert = await within(region).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 300 seconds.');
    expect(alert).toHaveTextContent('Reference: req-complete-429');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-complete-422',
        fields: [
          {
            path: 'newPassword',
            code: 'PASSWORD_TOO_COMMON',
            message: 'Password does not meet the requirements.',
          },
        ],
      }),
    );
    fireEvent.click(submit);
    expect(
      await within(region).findByText('Password does not meet the requirements.'),
    ).toBeInTheDocument();
    expect(within(region).getByLabelText('New password for device reset')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });
});
