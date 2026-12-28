import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiPost } from '../../lib/api-client';
import { expectNoA11yViolations } from '../../test/axe';
import { renderWithQuery } from '../../test/utils';
import { PrivacyScreen } from './index';
import {
  PRIVACY_CONTACT_MAX,
  PRIVACY_MESSAGE_MAX,
  validatePrivacyRequest,
} from './privacy-validation';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return { ...actual, apiGet: vi.fn(), apiPost: vi.fn() };
});

const LEGAL = { termsVersion: 'terms-2026-12', privacyNoticeVersion: 'privacy-2026-12' };

function stubLegal(
  impl: () => Promise<unknown> = () => Promise.resolve(LEGAL),
): void {
  vi.mocked(apiGet).mockImplementation(((path: string) => {
    if (path === '/meta/legal') return impl();
    throw new Error(`Unexpected GET ${path}`);
  }) as unknown as typeof apiGet);
}

function renderPrivacy(signedIn = false) {
  window.history.replaceState(null, '', '/#/privacy');
  return renderWithQuery(<PrivacyScreen signedIn={signedIn} />);
}

async function renderLoaded(): Promise<void> {
  renderPrivacy();
  await screen.findByRole('heading', { level: 1, name: 'Privacy Notice' });
  expect(await screen.findByText(/Current notice version:/)).toHaveTextContent(
    'privacy-2026-12',
  );
}

function fillForm(contact: string, message: string): void {
  fireEvent.change(screen.getByLabelText('Contact details'), { target: { value: contact } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: message } });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  window.history.replaceState(null, '', '/');
  stubLegal();
});

describe('PrivacyScreen notice', () => {
  it('renders the versioned plain-language notice with inventory, retention, recipients, transfers, rights and placeholders', async () => {
    await renderLoaded();

    expect(apiGet).toHaveBeenCalledWith('/meta/legal');
    expect(screen.getByText(/Current notice version:/)).toHaveTextContent('terms-2026-12');
    expect(screen.getByText(/Current notice version:/)).toHaveTextContent('privacy-2026-12');

    // Controller placeholders are clearly marked, never invented.
    expect(screen.getByText('[CONTROLLER NAME — owner to fill before launch]')).toBeInTheDocument();
    expect(
      screen.getByText('[CONTROLLER CONTACT — owner to fill before launch]'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('[CONTROLLER ADDRESS — owner to fill before launch]'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('[PRIVACY CONTACT ADDRESS — owner to fill before launch]'),
    ).toBeInTheDocument();

    // Data inventory table: purposes, lawful bases and retention.
    const table = screen.getByRole('table', {
      name: /Personal data inventory with purposes, lawful bases and retention periods/,
    });
    expect(within(table).getByText('Lawful basis')).toBeInTheDocument();
    expect(within(table).getByText('Retention')).toBeInTheDocument();
    expect(within(table).getByText('Provide and secure the account')).toBeInTheDocument();
    expect(within(table).getByText('Contract; legal compliance')).toBeInTheDocument();
    expect(
      within(table).getByText('Respond to data-subject and privacy enquiries without a user account'),
    ).toBeInTheDocument();
    expect(within(table).getAllByText('Legitimate interests').length).toBeGreaterThan(0);
    expect(within(table).getByText('12 months after receipt, then purged')).toBeInTheDocument();
    expect(
      within(table).getByText('Daily copies 30 days; point-in-time recovery 7 days'),
    ).toBeInTheDocument();

    // Required privacy duties sections.
    expect(screen.getByRole('heading', { level: 2, name: 'How long we keep data' })).toBeInTheDocument();
    expect(screen.getAllByText(/abandoned drafts expire after 90 days/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Idempotency records: 7 days/)).toBeInTheDocument();
    expect(screen.getAllByText(/targeted at Singapore/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Frankfurter v2/)).toBeInTheDocument();
    expect(screen.getByText(/We send no user identifiers to the rate provider/)).toBeInTheDocument();
    expect(screen.getByText(/section 26/)).toBeInTheDocument();
    expect(screen.getByText(/Data Protection Authority of Sri Lanka \(the Authority\)/)).toBeInTheDocument();
    expect(screen.getByText(/We aim to answer requests within one month/)).toBeInTheDocument();
    expect(screen.getAllByText(/adults aged 18 or over/).length).toBeGreaterThan(0);
    expect(screen.getByText(/No account or sign-in is needed/)).toBeInTheDocument();

    // Public page navigation (signed out).
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '#/signin');
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '#/signup',
    );
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Skip to main content' }));
    expect(screen.getByRole('main')).toHaveFocus();

    await expectNoA11yViolations(document.body);
  });

  it('shows the signed-in back link and loading/error/retry states for legal versions without hiding the notice', async () => {
    stubLegal(() => new Promise(() => undefined));
    const first = renderPrivacy(true);
    expect(await screen.findByText('Loading current notice version…')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy Notice' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Seer' })).toHaveAttribute(
      'href',
      '#/dashboard',
    );
    first.unmount();

    let fail = true;
    stubLegal(() => {
      if (fail) {
        return Promise.reject(
          new ApiError({
            status: 503,
            code: 'SERVICE_UNAVAILABLE',
            message: 'Try again shortly.',
            requestId: 'req-legal-503',
          }),
        );
      }
      return Promise.resolve(LEGAL);
    });
    renderPrivacy();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the current notice version');
    expect(alert).toHaveTextContent('Try again shortly.');
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy Notice' })).toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Current notice version:/)).toHaveTextContent(
      'privacy-2026-12',
    );
    await expectNoA11yViolations(document.body);
  });
});

describe('PrivacyRequestForm', () => {
  it('validates the exact length boundaries (contact 0/1/200/201, message 0/1/4000/4001)', () => {
    expect(validatePrivacyRequest('', '')).toEqual({
      contact: 'This field is required.',
      message: 'This field is required.',
    });
    expect(validatePrivacyRequest('a', 'm')).toEqual({});
    expect(validatePrivacyRequest('a'.repeat(PRIVACY_CONTACT_MAX), 'm'.repeat(PRIVACY_MESSAGE_MAX))).toEqual({});
    expect(validatePrivacyRequest('a'.repeat(PRIVACY_CONTACT_MAX + 1), 'm')).toEqual({
      contact: 'Contact details must be at most 200 characters.',
    });
    expect(validatePrivacyRequest('a', 'm'.repeat(PRIVACY_MESSAGE_MAX + 1))).toEqual({
      message: 'Message must be at most 4000 characters.',
    });
  });

  it('shows required and length errors before calling the API and wires aria-invalid/aria-describedby', async () => {
    await renderLoaded();
    const submit = screen.getByRole('button', { name: 'Send privacy request' });
    fireEvent.click(submit);
    expect(screen.getAllByText('This field is required.')).toHaveLength(2);
    const contactInput = screen.getByLabelText('Contact details');
    const messageInput = screen.getByLabelText('Message');
    expect(contactInput).toHaveAttribute('aria-invalid', 'true');
    expect(messageInput).toHaveAttribute('aria-invalid', 'true');
    const contactErrorId = (contactInput.getAttribute('aria-describedby') ?? '').split(' ').pop() ?? '';
    expect(document.getElementById(contactErrorId)).toHaveTextContent('This field is required.');
    expect(apiPost).not.toHaveBeenCalled();

    fillForm('a'.repeat(PRIVACY_CONTACT_MAX + 1), 'Hello');
    fireEvent.click(submit);
    expect(screen.getByText('Contact details must be at most 200 characters.')).toBeInTheDocument();
    expect(screen.queryByText('Message must be at most 4000 characters.')).not.toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    fillForm('a'.repeat(PRIVACY_CONTACT_MAX), 'm'.repeat(PRIVACY_MESSAGE_MAX + 1));
    fireEvent.click(submit);
    expect(screen.getByText('Message must be at most 4000 characters.')).toBeInTheDocument();
    expect(messageInput).toHaveAttribute('aria-invalid', 'true');
    expect(apiPost).not.toHaveBeenCalled();

    fillForm('a'.repeat(PRIVACY_CONTACT_MAX), 'm'.repeat(PRIVACY_MESSAGE_MAX));
    vi.mocked(apiPost).mockResolvedValue({ accepted: true } as never);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/privacy-requests',
        { contact: 'a'.repeat(200), message: 'm'.repeat(4000) },
        { skipSessionEvents: true },
      ),
    );
    expect(await screen.findByText('Privacy request accepted')).toBeInTheDocument();
  });

  it('accepts a minimal 1/1 request, shows the success state and can reset the form', async () => {
    vi.mocked(apiPost).mockResolvedValue({ accepted: true } as never);
    await renderLoaded();
    fillForm('a', 'm');
    fireEvent.click(screen.getByRole('button', { name: 'Send privacy request' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/privacy-requests',
        { contact: 'a', message: 'm' },
        { skipSessionEvents: true },
      ),
    );
    const success = await screen.findByText('Privacy request accepted');
    expect(success.closest('[role="status"]')).toHaveTextContent(
      'Your privacy request has been accepted. We aim to respond within one month.',
    );
    expect(screen.queryByLabelText('Contact details')).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    fireEvent.click(screen.getByRole('button', { name: 'Send another request' }));
    expect(screen.getByLabelText('Contact details')).toHaveValue('');
    expect(screen.getByLabelText('Message')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Send privacy request' })).toBeInTheDocument();
  });

  it('shows Retry-After messaging for 429 and keeps the entered values', async () => {
    vi.mocked(apiPost).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-priv-429',
        retryAfterSeconds: 120,
      }),
    );
    await renderLoaded();
    fillForm('me@example.com', 'Please delete my data.');
    fireEvent.click(screen.getByRole('button', { name: 'Send privacy request' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not send your privacy request');
    expect(alert).toHaveTextContent('Too many requests. Try again in 120 seconds.');
    expect(alert).toHaveTextContent('Reference: req-priv-429');
    expect(screen.getByLabelText('Contact details')).toHaveValue('me@example.com');
    expect(screen.getByLabelText('Message')).toHaveValue('Please delete my data.');
    await expectNoA11yViolations(document.body);
  });

  it('maps server 422 field errors and surfaces a general error with its reference', async () => {
    await renderLoaded();
    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-priv-422',
        fields: [
          { path: 'contact', code: 'TOO_LONG', message: 'Contact is too long.' },
          { path: 'message', code: 'TOO_LONG', message: 'Message is too long.' },
        ],
      }),
    );
    fillForm('me@example.com', 'Hello');
    fireEvent.click(screen.getByRole('button', { name: 'Send privacy request' }));
    expect(await screen.findByText('Contact is too long.')).toBeInTheDocument();
    expect(screen.getByText('Message is too long.')).toBeInTheDocument();
    expect(screen.getByLabelText('Contact details')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Message')).toHaveAttribute('aria-invalid', 'true');

    vi.mocked(apiPost).mockRejectedValueOnce(
      new ApiError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'The service is temporarily unavailable.',
        requestId: 'req-priv-503',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send privacy request' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not send your privacy request');
    expect(alert).toHaveTextContent('The service is temporarily unavailable.');
    expect(alert).toHaveTextContent('Reference: req-priv-503');
  });
});
