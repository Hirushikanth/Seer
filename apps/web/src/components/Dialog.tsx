import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './field-utils';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableWithin(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getAttribute('aria-hidden') !== 'true' && !element.hasAttribute('hidden'),
  );
}

export interface DialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly description?: string | undefined;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  /** Focused first on open; defaults to the first focusable element in the dialog. */
  readonly initialFocusRef?: RefObject<HTMLElement | null> | undefined;
  /** Close when clicking the backdrop (default true). */
  readonly closeOnBackdrop?: boolean | undefined;
  /** Hide the header close button when the dialog offers its own explicit dismissal. */
  readonly hideCloseButton?: boolean | undefined;
  readonly size?: 'sm' | 'md' | 'lg' | undefined;
  readonly className?: string | undefined;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
};

// Accessible modal dialog: role="dialog" + aria-modal, labelled by its heading, focuses the
// first control (or initialFocusRef) on open, traps Tab/Shift+Tab inside, closes on Escape
// and returns focus to the previously focused element on close.
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  initialFocusRef,
  closeOnBackdrop = true,
  hideCloseButton = false,
  size = 'md',
  className,
}: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const reactId = useId();
  const safeId = reactId.replace(/[^A-Za-z0-9_-]/g, '');
  const titleId = `dialog-${safeId}-title`;
  const descriptionId = `dialog-${safeId}-description`;

  // Keep the latest onClose in a layout effect so key/backdrop handlers never invoke a stale
  // closure (e.g. ConfirmDialog's loading guard) in the window before passive effects flush.
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const initialTarget =
      initialFocusRef?.current ?? focusableWithin(dialog)[0] ?? dialog;
    initialTarget.focus();

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const currentDialog = dialogRef.current;
      if (currentDialog === null) return;
      const focusables = focusableWithin(currentDialog);
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) {
        event.preventDefault();
        currentDialog.focus();
        return;
      }
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || active === currentDialog || !currentDialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !currentDialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previouslyFocused !== null && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        className={cx(
          'max-h-[90vh] w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 text-slate-900 shadow-xl focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
          SIZE_CLASSES[size],
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          {hideCloseButton ? null : (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="rounded-md px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100 dark:focus-visible:ring-emerald-400"
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
        </div>
        {description !== undefined ? (
          <p id={descriptionId} className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {description}
          </p>
        ) : null}
        <div className="mt-4">{children}</div>
        {footer !== undefined ? <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}
