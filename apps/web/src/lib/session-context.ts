// Session context and hook (kept apart from SessionProvider so fast refresh stays happy).
import { createContext, useContext } from 'react';
import type { DeviceReset, User } from './types';

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'suspended' | 'error';

export interface SessionContextValue {
  readonly status: SessionStatus;
  readonly user: User | null;
  readonly csrfToken: string | null;
  readonly pendingDeviceReset: DeviceReset | null;
  readonly reauthenticatedUntil: string | null;
  readonly expiresAt: string | null;
  /** Bootstrap failure when status is 'error'. */
  readonly error: unknown;
  /** Call after a successful sign-up/sign-in response (sets the CSRF token and user). */
  readonly establishSession: (result: { user: User; csrfToken: string }) => void;
  /**
   * Replace only the signed-in user (e.g. after PATCH /settings returns the updated User).
   * Leaves the CSRF token, pending device reset, expiry and query cache untouched.
   */
  readonly updateUser: (user: User) => void;
  /** Revoke the session on the server, clear local state/cache and route to sign-in. */
  readonly signOut: () => Promise<void>;
  /** Re-run GET /session (e.g. after reauthentication rotates the CSRF token). */
  readonly refresh: () => Promise<void>;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (context === null) throw new Error('useSession must be used inside SessionProvider');
  return context;
}
