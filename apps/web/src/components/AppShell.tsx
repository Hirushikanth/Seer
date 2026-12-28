import type { MouseEvent, ReactNode } from 'react';
import { formatTimestamp } from '../lib/format';
import { useLocation } from '../lib/router';
import type { DeviceReset, DateFormat, User } from '../lib/types';
import { NAV_ROUTES } from '../routes';
import { Alert } from './Alert';
import { Button } from './Button';
import { cx } from './field-utils';
import { Link } from './Router';

export interface AppShellProps {
  readonly user: User | null;
  /** When true the shell shows a read-only banner and the nav items are disabled. */
  readonly suspended?: boolean | undefined;
  /** Pending trusted-device password reset from GET /session; shown in every active session. */
  readonly pendingDeviceReset?: DeviceReset | null | undefined;
  readonly onSignOut: () => void | Promise<void>;
  readonly children: ReactNode;
}

const NAV_LINK_CLASSES =
  'rounded-md px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-slate-900';

const NAV_CURRENT_CLASSES =
  'bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100';

const BANNER_LINK_CLASSES =
  'rounded-sm font-medium underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 dark:focus-visible:ring-amber-300';

function isCurrentPath(current: string, target: string): boolean {
  return current === target || current.startsWith(`${target}/`);
}

// Application chrome: skip link, banner/header with primary nav and user menu, and the main
// landmark. The dark: utilities are driven by <html data-theme="..."> (src/lib/theme.ts).
// A pending trusted-device password reset renders a persistent warning banner here so it is
// visible in every active session; the contract offers no per-session dismissal, so it stays
// until the reset is cancelled or completed.
export function AppShell({
  user,
  suspended = false,
  pendingDeviceReset = null,
  onSignOut,
  children,
}: AppShellProps) {
  const location = useLocation();
  const dateFormat: DateFormat = user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const timeZone = user?.timeZone ?? 'UTC';
  const showResetBanner =
    !suspended && pendingDeviceReset !== null && pendingDeviceReset.status === 'PENDING';

  const skipToMain = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    const main = document.getElementById('main-content');
    if (main !== null) {
      main.focus();
      main.scrollIntoView?.();
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <a
        href="#main-content"
        onClick={skipToMain}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-emerald-700 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        Skip to main content
      </a>
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
          {suspended ? (
            <span className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Seer
            </span>
          ) : (
            <Link
              to="/dashboard"
              className="rounded-md text-lg font-semibold tracking-tight text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:text-slate-100 dark:focus-visible:ring-emerald-400"
            >
              Seer
            </Link>
          )}
          <nav aria-label="Primary" className="order-3 w-full sm:order-2 sm:w-auto sm:flex-1">
            <ul className="flex flex-wrap items-center gap-1">
              {NAV_ROUTES.map((route) => {
                const current = isCurrentPath(location.path, route.path);
                return (
                  <li key={route.path}>
                    {suspended ? (
                      <span
                        aria-disabled="true"
                        className={cx(NAV_LINK_CLASSES, 'cursor-not-allowed opacity-60')}
                      >
                        {route.label}
                      </span>
                    ) : (
                      <Link
                        to={route.path}
                        aria-current={current ? 'page' : undefined}
                        className={cx(NAV_LINK_CLASSES, current ? NAV_CURRENT_CLASSES : false)}
                      >
                        {route.label}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="order-2 ml-auto flex items-center gap-3 sm:order-3">
            {user !== null ? (
              <span className="text-sm text-slate-600 dark:text-slate-400">{user.username}</span>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => void onSignOut()}>
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 focus:outline-none"
      >
        {suspended ? (
          <Alert variant="warning" title="Read-only: profile suspended" className="mb-4">
            This profile is suspended because the deletion grace period ended. Nothing can be
            changed and the account can no longer be recovered.
          </Alert>
        ) : null}
        {showResetBanner ? (
          <Alert variant="warning" title="Trusted-device reset pending" className="mb-4">
            <p>
              A password reset was requested from a trusted device. It becomes effective at{' '}
              <strong>
                {formatTimestamp(pendingDeviceReset.effectiveAt, dateFormat, timeZone)}
              </strong>{' '}
              and expires at {formatTimestamp(pendingDeviceReset.expiresAt, dateFormat, timeZone)}.
            </p>
            <p className="mt-1">
              To cancel it, sign in with your password, use a recovery code, or cancel it from a
              session created before the request after re-entering your password.{' '}
              <Link to="/settings/security" className={BANNER_LINK_CLASSES}>
                Review in security settings
              </Link>
            </p>
          </Alert>
        ) : null}
        {children}
      </main>
      <footer className="border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-3 text-sm text-slate-600 dark:text-slate-400">
          <span>Seer — personal finance</span>
          {suspended ? null : (
            <Link
              to="/privacy"
              className="rounded-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
            >
              Privacy notice
            </Link>
          )}
        </div>
      </footer>
    </div>
  );
}
