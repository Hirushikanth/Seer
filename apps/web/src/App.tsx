import { useEffect } from 'react';
import { Alert } from './components/Alert';
import { AppShell } from './components/AppShell';
import { Link, Routes } from './components/Router';
import { ErrorState, LoadingState } from './components/States';
import { useLocation, navigate } from './lib/router';
import { useSession } from './lib/session-context';
import { useTheme } from './lib/theme';
import { APP_ROUTES, DEFAULT_ROUTE_PATH } from './routes';
import { RecoveryScreen } from './screens/auth/RecoveryScreen';
import { SignInScreen } from './screens/auth/SignInScreen';
import { SignUpScreen } from './screens/auth/SignUpScreen';
import { PrivacyScreen } from './screens/privacy';

const AUTH_PATHS: ReadonlySet<string> = new Set(['/signin', '/signup', '/recovery']);

function Redirect({ to }: { readonly to: string }) {
  useEffect(() => {
    navigate(to, { replace: true });
  }, [to]);
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <h1 className="sr-only">Seer</h1>
      <LoadingState label="Loading Seer…" />
    </main>
  );
}

function AuthRoutes({ path }: { readonly path: string }) {
  if (path === '/signup') return <SignUpScreen />;
  if (path === '/recovery') return <RecoveryScreen />;
  return <SignInScreen />;
}

function NotFound() {
  return (
    <section aria-labelledby="not-found-heading" className="space-y-3">
      <h1 id="not-found-heading" className="text-2xl font-semibold tracking-tight">
        Page not found
      </h1>
      <p className="text-sm text-slate-600 dark:text-slate-400">
        That page does not exist in Seer.
      </p>
      <Link
        to={DEFAULT_ROUTE_PATH}
        className="text-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
      >
        Go to Dashboard
      </Link>
    </section>
  );
}

function SuspendedNotice() {
  return (
    <section aria-labelledby="suspended-heading" className="space-y-3">
      <h1 id="suspended-heading" className="text-2xl font-semibold tracking-tight">
        Profile suspended
      </h1>
      <p className="text-sm text-slate-700 dark:text-slate-300">
        The deletion grace period for this profile has ended. The account is read-only and can no
        longer be recovered by signing in.
      </p>
      <Link
        to="/signin"
        className="text-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
      >
        Return to sign in
      </Link>
    </section>
  );
}

function FullPageError({ error, onRetry }: { readonly error: unknown; readonly onRetry: () => void }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 bg-slate-50 px-4 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <p className="text-xs font-semibold tracking-[0.3em] text-emerald-700 uppercase dark:text-emerald-400">
        Personal finance
      </p>
      <h1 className="text-3xl font-semibold tracking-tight">Seer</h1>
      <ErrorState error={error} title="Seer could not start" onRetry={onRetry} />
    </main>
  );
}

export function App() {
  const session = useSession();
  const { path } = useLocation();
  useTheme(session.user?.preferences.theme);

  // Public privacy pages render with or without a session (and even while the session
  // bootstrap is loading or has failed) so signed-out users can read the notice and use the
  // contact form without an account.
  if (path === '/privacy') {
    return <PrivacyScreen signedIn={session.status === 'authenticated'} />;
  }

  if (session.status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <h1 className="sr-only">Seer</h1>
        <LoadingState label="Loading Seer…" />
      </main>
    );
  }

  if (session.status === 'error') {
    return <FullPageError error={session.error} onRetry={() => void session.refresh()} />;
  }

  if (session.status === 'suspended') {
    return (
      <AppShell user={session.user} suspended onSignOut={session.signOut}>
        <SuspendedNotice />
      </AppShell>
    );
  }

  if (session.status === 'unauthenticated') {
    return <AuthRoutes path={path} />;
  }

  // Authenticated: auth routes and the root redirect to the default daily-use screen.
  if (path === '/' || AUTH_PATHS.has(path)) {
    return <Redirect to={DEFAULT_ROUTE_PATH} />;
  }

  const pendingReset = session.pendingDeviceReset;
  return (
    <AppShell user={session.user} onSignOut={session.signOut}>
      {pendingReset !== null && pendingReset.status === 'PENDING' ? (
        <Alert variant="warning" title="Trusted-device reset pending" className="mb-4">
          A password reset was requested from a trusted device. It takes effect at{' '}
          {pendingReset.effectiveAt}. Signing in with your password, or using a recovery code,
          cancels it.
        </Alert>
      ) : null}
      <Routes routes={APP_ROUTES} fallback={<NotFound />} />
    </AppShell>
  );
}
