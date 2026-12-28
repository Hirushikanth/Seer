import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api-client';
import { expectNoA11yViolations } from '../test/axe';
import { ConfirmDialog } from './ConfirmDialog';

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ConfirmDialog (shared)', () => {
  it('starts focus on Cancel, traps Tab and closes on Escape, with no axe violations', async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <main>
        <h1>Test page</h1>
        <ConfirmDialog
          title="Delete item?"
          description="This cannot be undone."
          confirmLabel="Delete"
          onCancel={onCancel}
          onConfirm={onConfirm}
        >
          <p>Extra detail.</p>
        </ConfirmDialog>
      </main>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Delete item?' });
    expect(dialog).toHaveAccessibleDescription('This cannot be undone.');
    expect(within(dialog).getByText('Extra detail.')).toBeInTheDocument();
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(cancel).toHaveFocus();

    // Tab wraps from the last control back to the first focusable (the close button in the
    // header); Shift+Tab wraps from there back to the last control.
    confirm.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    const closeButton = within(dialog).getByRole('button', { name: 'Close dialog' });
    expect(closeButton).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    await expectNoA11yViolations(document.body);
  });

  it('disables Cancel and ignores Escape while confirming, then shows a rejected confirm inline with Retry-After and reference', async () => {
    const pending = deferred();
    const onCancel = vi.fn();
    const onConfirm = vi.fn(() => pending.promise);
    render(
      <ConfirmDialog
        title="Revoke device?"
        confirmLabel="Revoke"
        pendingLabel="Revoking…"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Revoke device?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Revoking…' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();

    pending.reject(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-confirm-429',
        retryAfterSeconds: 12,
      }),
    );
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('That action did not complete');
    expect(alert).toHaveTextContent('Too many requests. Try again in 12 seconds.');
    expect(alert).toHaveTextContent('Reference: req-confirm-429');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await expectNoA11yViolations(document.body);
  });

  it('honours Escape immediately after a rejected confirm renders its error', async () => {
    const pending = deferred();
    const onCancel = vi.fn();
    const onConfirm = vi.fn(() => pending.promise);
    render(
      <ConfirmDialog
        title="Revoke device?"
        confirmLabel="Revoke"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Revoke device?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    pending.reject(
      new ApiError({
        status: 409,
        code: 'ACCOUNT_NOT_EMPTY',
        message: 'Still in use.',
        requestId: 'req-confirm-race',
      }),
    );
    // Resolve on the DOM mutation that commits the error, before React's passive effects flush.
    await new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (dialog.querySelector('[role="alert"]') !== null) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(dialog, { subtree: true, childList: true, characterData: true });
    });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('supports a custom renderError and resolves through onConfirm', async () => {
    const onCancel = vi.fn();
    const onConfirm = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(
        new ApiError({ status: 409, code: 'INVALID_STATE_TRANSITION', message: 'Conflict.' }),
      )
      .mockResolvedValueOnce(undefined);
    render(
      <ConfirmDialog
        title="Proceed?"
        confirmLabel="Proceed"
        confirmVariant="primary"
        errorTitle="Nope"
        onCancel={onCancel}
        onConfirm={onConfirm}
        renderError={(error) => <p role="alert">Custom: {(error as Error).message}</p>}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Proceed?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Proceed' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Custom: Conflict.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Proceed' }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
