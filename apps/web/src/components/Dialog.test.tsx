import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { expectNoA11yViolations } from '../test/axe';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { TextField } from './TextField';

function DialogHarness({ onClose = vi.fn() }: { readonly onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <main>
      <h1>Dialog test</h1>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        Open dialog
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
        title="Discard draft"
        description="This cannot be undone."
        initialFocusRef={nameRef}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setOpen(false);
              }}
            >
              Discard
            </Button>
          </>
        }
      >
        <TextField ref={nameRef} label="Reason" />
      </Dialog>
    </main>
  );
}

describe('Dialog', () => {
  it('renders an accessible modal dialog and focuses initialFocusRef', () => {
    render(<DialogHarness />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Discard draft' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('This cannot be undone.');
    expect(screen.getByLabelText('Reason')).toHaveFocus();
  });

  it('traps Tab and Shift+Tab inside the dialog', () => {
    render(<DialogHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
    const close = screen.getByRole('button', { name: 'Close dialog' });
    const discard = screen.getByRole('button', { name: 'Discard' });
    const reason = screen.getByLabelText('Reason');

    discard.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();

    close.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(discard).toHaveFocus();

    // Tabbing from a middle element is left to the browser's native order.
    reason.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(reason).toHaveFocus();
  });

  it('closes on Escape and returns focus to the trigger', () => {
    const onClose = vi.fn();
    render(<DialogHarness onClose={onClose} />);
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes on backdrop click but not on content clicks', () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="Confirm" footer={<Button onClick={onClose}>OK</Button>}>
        <p>Body text</p>
      </Dialog>,
    );
    fireEvent.mouseDown(screen.getByText('Body text'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('can hide the header close button and omit the backdrop dismissal', () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="Confirm" hideCloseButton closeOnBackdrop={false} footer={<Button onClick={onClose}>OK</Button>}>
        <p>Body text</p>
      </Dialog>,
    );
    expect(screen.queryByRole('button', { name: 'Close dialog' })).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'OK' })).toHaveFocus();
  });

  it('has no axe violations while open', async () => {
    render(
      <Dialog open onClose={() => undefined} title="Rename account" description="Choose a new name.">
        <TextField label="Name" defaultValue="Cash" />
      </Dialog>,
    );
    await expectNoA11yViolations(document.body);
  });
});
