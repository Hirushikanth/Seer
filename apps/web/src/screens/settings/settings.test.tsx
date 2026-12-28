import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiPatch } from '../../lib/api-client';
import type { User } from '../../lib/types';
import { expectNoA11yViolations } from '../../test/axe';
import { renderWithQuery } from '../../test/utils';
import SettingsScreen from './index';
import type { AccountOptionDto } from '../../lib/ledger-types';

const mocks = vi.hoisted(() => ({
  useCurrencies: vi.fn(),
  session: {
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
        defaultAccountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    } as User,
    csrfToken: 'csrf-1' as string | null,
    establishSession: vi.fn(),
    updateUser: vi.fn(),
    refresh: vi.fn(),
  },
}));

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return { ...actual, apiGet: vi.fn(), apiPatch: vi.fn() };
});

vi.mock('../../lib/meta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/meta')>();
  return { ...actual, useCurrencies: () => mocks.useCurrencies() };
});

vi.mock('../../lib/session-context', () => ({
  useSession: () => ({
    status: mocks.session.status,
    user: mocks.session.user,
    csrfToken: mocks.session.csrfToken,
    pendingDeviceReset: null,
    reauthenticatedUntil: null,
    expiresAt: null,
    error: null,
    establishSession: mocks.session.establishSession,
    updateUser: mocks.session.updateUser,
    signOut: vi.fn(),
    refresh: mocks.session.refresh,
  }),
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACC_CASH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC_USD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACC_OLD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const CURRENCIES = [
  { code: 'LKR', decimalPlaces: 2 },
  { code: 'USD', decimalPlaces: 2 },
  { code: 'EUR', decimalPlaces: 2 },
  { code: 'GBP', decimalPlaces: 2 },
  { code: 'INR', decimalPlaces: 2 },
  { code: 'AUD', decimalPlaces: 2 },
  { code: 'JPY', decimalPlaces: 0 },
  { code: 'SGD', decimalPlaces: 2 },
  { code: 'AED', decimalPlaces: 2 },
  { code: 'CAD', decimalPlaces: 2 },
];

const ACCOUNTS: readonly AccountOptionDto[] = [
  { id: ACC_CASH, name: 'Cash', currency: 'LKR', status: 'ACTIVE' },
  { id: ACC_USD, name: 'Bank USD', currency: 'USD', status: 'ACTIVE' },
  { id: ACC_OLD, name: 'Old Card', currency: 'LKR', status: 'ARCHIVED' },
];

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: USER_ID,
    username: 'alice',
    reportingCurrency: 'LKR',
    timeZone: 'Asia/Colombo',
    preferences: {
      dateFormat: 'DD/MM/YYYY',
      numberFormat: '1,234.56',
      theme: 'system',
      defaultAccountId: ACC_CASH,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function installApi(settingsUser: User, accounts: readonly AccountOptionDto[] = ACCOUNTS): void {
  vi.mocked(apiGet).mockImplementation(async (path: string) => {
    if (path === '/settings') return settingsUser as never;
    if (path === '/accounts') return { items: accounts } as never;
    if (path === '/meta/legal') {
      return { termsVersion: '2026-01', privacyNoticeVersion: '2026-01' } as never;
    }
    throw new Error(`Unexpected GET ${path}`);
  });
}

function renderSettings() {
  window.history.replaceState(null, '', '/#/settings');
  return renderWithQuery(
    <main>
      <SettingsScreen />
    </main>,
  );
}

async function findForm(): Promise<void> {
  await screen.findByLabelText('Reporting currency');
}

function formElement(): HTMLFormElement {
  const form = document.querySelector('form');
  if (form === null) throw new Error('Settings form not found');
  return form;
}

const FIELD_LABELS = [
  'Reporting currency',
  'Time zone',
  'Date format',
  'Number format',
  'Theme',
  'Default account',
] as const;

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPatch).mockReset();
  mocks.useCurrencies.mockReset();
  mocks.useCurrencies.mockReturnValue({
    data: { items: CURRENCIES },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
  mocks.session.status = 'authenticated';
  mocks.session.csrfToken = 'csrf-1';
  mocks.session.user = makeUser();
  mocks.session.establishSession.mockReset();
  mocks.session.updateUser.mockReset();
  mocks.session.refresh.mockReset();
  mocks.session.refresh.mockResolvedValue(undefined);
  delete document.documentElement.dataset.theme;
  window.history.replaceState(null, '', '/');
  installApi(makeUser());
});

describe('SettingsScreen — loading and rendering', () => {
  it('loads the User from GET /settings and renders an accessible form with saved values', async () => {
    renderSettings();
    await findForm();
    expect(apiGet).toHaveBeenCalledWith('/settings');
    expect(screen.getByLabelText('Reporting currency')).toHaveValue('LKR');
    expect(screen.getByLabelText('Time zone')).toHaveValue('Asia/Colombo');
    expect(screen.getByLabelText('Date format')).toHaveValue('DD/MM/YYYY');
    expect(screen.getByLabelText('Number format')).toHaveValue('1,234.56');
    expect(screen.getByLabelText('Theme')).toHaveValue('system');
    expect(screen.getByLabelText('Default account')).toHaveValue(ACC_CASH);
    expect(screen.getByRole('option', { name: 'Old Card (LKR) (archived)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(
      screen.getByText(/Seer is not a password manager or document store/),
    ).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('links to the Security settings screen with an honest summary', async () => {
    renderSettings();
    await findForm();
    const security = await screen.findByRole('region', { name: 'Security' });
    expect(security).toHaveTextContent(
      'Change your password, regenerate recovery codes, manage sessions and trusted devices, and export or close your profile.',
    );
    expect(within(security).getByRole('link', { name: 'Security settings' })).toHaveAttribute(
      'href',
      '#/settings/security',
    );
    await expectNoA11yViolations(document.body);
  });

  it('shows a read-only Legal section with the current legal versions and a privacy notice link', async () => {
    renderSettings();
    await findForm();
    const legal = await screen.findByRole('region', { name: 'Legal' });
    expect(legal).toHaveTextContent('Terms of Service');
    expect(legal).toHaveTextContent('Version 2026-01 (current)');
    expect(legal).toHaveTextContent('Privacy Notice');
    expect(legal).toHaveTextContent(
      'Your profile records the terms and privacy notice versions you accepted at sign-up',
    );
    expect(within(legal).getByRole('link', { name: 'Privacy Notice' })).toHaveAttribute(
      'href',
      '#/privacy',
    );
    expect(within(legal).queryByRole('button')).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('shows an error state with retry when settings fail to load', async () => {
    let fail = true;
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/settings') {
        if (fail) {
          throw new ApiError({
            status: 503,
            code: 'SERVICE_UNAVAILABLE',
            message: 'Try again shortly.',
            requestId: 'req-503',
          });
        }
        return makeUser() as never;
      }
      if (path === '/accounts') return { items: ACCOUNTS } as never;
      if (path === '/meta/legal') {
        return { termsVersion: '2026-01', privacyNoticeVersion: '2026-01' } as never;
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    renderSettings();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load settings');
    expect(alert).toHaveTextContent('Try again shortly.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Reporting currency')).toBeInTheDocument();
  });
});

describe('SettingsScreen — PATCH payload semantics', () => {
  it('submits only changed fields and changed preference keys, then updates the session user', async () => {
    const updated = makeUser({
      reportingCurrency: 'USD',
      timeZone: 'UTC',
      preferences: {
        dateFormat: 'MM/DD/YYYY',
        numberFormat: '1,234.56',
        theme: 'dark',
        defaultAccountId: ACC_CASH,
      },
    });
    vi.mocked(apiPatch).mockResolvedValue(updated as never);
    renderSettings();
    await findForm();

    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } });
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'UTC' } });
    fireEvent.change(screen.getByLabelText('Date format'), { target: { value: 'MM/DD/YYYY' } });
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    const save = screen.getByRole('button', { name: 'Save settings' });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(apiPatch).toHaveBeenCalledTimes(1));
    const [path, body] = vi.mocked(apiPatch).mock.calls[0] ?? [];
    expect(path).toBe('/settings');
    expect(body).toEqual({
      reportingCurrency: 'USD',
      timeZone: 'UTC',
      preferences: { dateFormat: 'MM/DD/YYYY', theme: 'dark' },
    });
    // Decimal-safe payload: every leaf is a string (or null), never a number.
    const leaves: unknown[] = [];
    JSON.stringify(body, (_key, value: unknown) => {
      leaves.push(value);
      return value;
    });
    expect(leaves.every((leaf) => typeof leaf !== 'number')).toBe(true);

    await waitFor(() => expect(mocks.session.updateUser).toHaveBeenCalledWith(updated));
    expect(mocks.session.establishSession).not.toHaveBeenCalled();
    expect(mocks.session.refresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('never submits an empty payload and ignores whitespace-only time-zone edits', async () => {
    renderSettings();
    await findForm();
    fireEvent.submit(formElement());
    expect(apiPatch).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Time zone'), {
      target: { value: '  Asia/Colombo  ' },
    });
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    fireEvent.submit(formElement());
    expect(apiPatch).not.toHaveBeenCalled();
  });

  it('can submit via the form (keyboard Enter equivalent)', async () => {
    const updated = makeUser({ reportingCurrency: 'USD' });
    vi.mocked(apiPatch).mockResolvedValue(updated as never);
    renderSettings();
    await findForm();
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } });
    fireEvent.submit(formElement());
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/settings', { reportingCurrency: 'USD' }),
    );
  });

  it('clears the default account with an explicit null and sets a new account id', async () => {
    const cleared = makeUser({
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1,234.56',
        theme: 'system',
        defaultAccountId: null,
      },
    });
    const reassigned = makeUser({
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1,234.56',
        theme: 'system',
        defaultAccountId: ACC_USD,
      },
    });
    vi.mocked(apiPatch).mockResolvedValueOnce(cleared as never);
    vi.mocked(apiPatch).mockResolvedValueOnce(reassigned as never);
    renderSettings();
    await findForm();

    fireEvent.change(screen.getByLabelText('Default account'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(apiPatch).toHaveBeenNthCalledWith(1, '/settings', {
        preferences: { defaultAccountId: null },
      }),
    );
    const firstBody = vi.mocked(apiPatch).mock.calls[0]?.[1];
    expect(firstBody).toEqual({ preferences: { defaultAccountId: null } });

    await waitFor(() => expect(screen.getByLabelText('Default account')).toHaveValue(''));
    fireEvent.change(screen.getByLabelText('Default account'), { target: { value: ACC_USD } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(apiPatch).toHaveBeenNthCalledWith(2, '/settings', {
        preferences: { defaultAccountId: ACC_USD },
      }),
    );
  });
});

describe('SettingsScreen — validation and server errors', () => {
  it('maps server 422 field errors onto the matching controls', async () => {
    vi.mocked(apiPatch).mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          {
            path: 'reportingCurrency',
            code: 'UNSUPPORTED_CURRENCY',
            message: 'Choose a supported currency.',
          },
          {
            path: 'timeZone',
            code: 'INVALID_TIME_ZONE',
            message: 'Choose a valid IANA time zone.',
          },
          {
            path: 'preferences.dateFormat',
            code: 'INVALID_ENUM',
            message: 'Choose a valid date format.',
          },
          {
            path: 'preferences.defaultAccountId',
            code: 'INVALID_FORMAT',
            message: 'Enter a valid UUID.',
          },
        ],
      }),
    );
    renderSettings();
    await findForm();
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } });
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'UTC' } });
    fireEvent.change(screen.getByLabelText('Date format'), { target: { value: 'MM/DD/YYYY' } });
    fireEvent.change(screen.getByLabelText('Default account'), { target: { value: ACC_USD } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(await screen.findByText('Choose a supported currency.')).toBeInTheDocument();
    expect(screen.getByText('Choose a valid IANA time zone.')).toBeInTheDocument();
    expect(screen.getByText('Choose a valid date format.')).toBeInTheDocument();
    expect(screen.getByText('Enter a valid UUID.')).toBeInTheDocument();
    expect(screen.getByLabelText('Reporting currency')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Time zone')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Date format')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Default account')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Could not save settings')).not.toBeInTheDocument();
  });

  it('surfaces unmatched 422 errors as a general alert with the request reference', async () => {
    vi.mocked(apiPatch).mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422b',
        fields: [{ path: 'body', code: 'MIN_PROPERTIES', message: 'Provide at least one setting to update.' }],
      }),
    );
    renderSettings();
    await findForm();
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save settings');
    expect(alert).toHaveTextContent('Check the highlighted fields.');
    expect(alert).toHaveTextContent('Reference: req-422b');
  });

  it('maps a 404 foreign default account onto the default account field', async () => {
    vi.mocked(apiPatch).mockRejectedValue(
      new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: 'The requested resource was not found.',
      }),
    );
    renderSettings();
    await findForm();
    fireEvent.change(screen.getByLabelText('Default account'), { target: { value: ACC_USD } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(
      await screen.findByText('That account was not found. Choose one of your accounts.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Default account')).toHaveAttribute('aria-invalid', 'true');
  });

  it('validates the time zone client-side (required, IANA, length) before PATCH', async () => {
    renderSettings();
    await findForm();
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'Not/AZone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Choose a valid IANA time zone.')).toBeInTheDocument();
    expect(screen.getByLabelText('Time zone')).toHaveAttribute('aria-invalid', 'true');
    expect(apiPatch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
    expect(apiPatch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'A'.repeat(65) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Time zone must be at most 64 characters.')).toBeInTheDocument();
    expect(apiPatch).not.toHaveBeenCalled();
  });

  it('shows Retry-After messaging for a 429 on PATCH', async () => {
    vi.mocked(apiPatch).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429',
        retryAfterSeconds: 30,
      }),
    );
    renderSettings();
    await findForm();
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save settings');
    expect(alert).toHaveTextContent('Too many requests. Try again in 30 seconds.');
  });
});

describe('SettingsScreen — theme and suspended profile', () => {
  it('applies the theme immediately on change and saves it with the updated session user', async () => {
    const updated = makeUser({
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1,234.56',
        theme: 'dark',
        defaultAccountId: ACC_CASH,
      },
    });
    vi.mocked(apiPatch).mockResolvedValue(updated as never);
    renderSettings();
    await findForm();
    expect(document.documentElement.dataset.theme).toBe('light');

    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(mocks.session.updateUser).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'light' } });
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(mocks.session.updateUser).toHaveBeenCalledWith(updated));
    expect(mocks.session.establishSession).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('is read-only when the profile is suspended', async () => {
    mocks.session.status = 'suspended';
    mocks.session.csrfToken = null;
    renderSettings();
    await findForm();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Read-only: profile suspended');
    expect(alert).toHaveTextContent('Settings cannot be changed while this profile is suspended.');
    for (const label of FIELD_LABELS) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    fireEvent.submit(formElement());
    expect(apiPatch).not.toHaveBeenCalled();
    await expectNoA11yViolations(document.body);
  });
});
