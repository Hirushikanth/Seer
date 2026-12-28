import type { ReactNode } from 'react';
import { LoadingState } from '../../components';
import { useSession } from '../../lib/session-context';

// Test-only wrapper that mounts the accounts screen only after the mocked fetchSession
// bootstrap has produced an authenticated session (mirrors App's authenticated branch).
export function AccountsTestGate({ children }: { readonly children: ReactNode }) {
  const session = useSession();
  if (session.status !== 'authenticated') return <LoadingState label="Loading Seer…" />;
  return <>{children}</>;
}
