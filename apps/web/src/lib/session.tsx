// Session bootstrap and auth state. GET /api/v1/session is the single source of truth for
// the signed-in user, the derived CSRF token and the pending device-reset banner.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { isApiError, onApiEvent, setCsrfToken } from './api-client';
import { endSession, fetchSession } from './auth-api';
import { navigate } from './router';
import { SessionContext, type SessionContextValue, type SessionStatus } from './session-context';
import type { DeviceReset, SessionView, User } from './types';

interface SessionState {
  readonly status: SessionStatus;
  readonly user: User | null;
  readonly csrfToken: string | null;
  readonly pendingDeviceReset: DeviceReset | null;
  readonly reauthenticatedUntil: string | null;
  readonly expiresAt: string | null;
  readonly error: unknown;
}

const LOADING_STATE: SessionState = {
  status: 'loading',
  user: null,
  csrfToken: null,
  pendingDeviceReset: null,
  reauthenticatedUntil: null,
  expiresAt: null,
  error: null,
};

function emptyState(status: SessionStatus, error: unknown = null): SessionState {
  return { ...LOADING_STATE, status, error };
}

function authenticatedState(view: SessionView): SessionState {
  return {
    status: 'authenticated',
    user: view.user,
    csrfToken: view.csrfToken,
    pendingDeviceReset: view.pendingDeviceReset,
    reauthenticatedUntil: view.reauthenticatedUntil,
    expiresAt: view.expiresAt,
    error: null,
  };
}

export function SessionProvider({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<SessionState>(LOADING_STATE);

  const applyFailure = useCallback((error: unknown): void => {
    setCsrfToken(null);
    if (isApiError(error) && error.status === 401) {
      setState(emptyState('unauthenticated'));
    } else if (isApiError(error) && error.status === 423) {
      setState((previous) => ({ ...emptyState('suspended'), user: previous.user }));
    } else {
      setState(emptyState('error', error));
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchSession().then(
      (view) => {
        if (!active) return;
        setCsrfToken(view.csrfToken);
        setState(authenticatedState(view));
      },
      (error: unknown) => {
        if (active) applyFailure(error);
      },
    );
    return () => {
      active = false;
    };
  }, [applyFailure]);

  useEffect(() => {
    const offExpired = onApiEvent('session-expired', () => {
      setCsrfToken(null);
      queryClient.clear();
      setState(emptyState('unauthenticated'));
    });
    const offSuspended = onApiEvent('suspended', () => {
      setCsrfToken(null);
      setState((previous) => ({ ...previous, status: 'suspended', csrfToken: null }));
    });
    return () => {
      offExpired();
      offSuspended();
    };
  }, [queryClient]);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const view = await fetchSession();
      setCsrfToken(view.csrfToken);
      setState(authenticatedState(view));
    } catch (error) {
      applyFailure(error);
    }
  }, [applyFailure]);

  const establishSession = useCallback(
    (result: { user: User; csrfToken: string }): void => {
      setCsrfToken(result.csrfToken);
      queryClient.clear();
      setState({
        status: 'authenticated',
        user: result.user,
        csrfToken: result.csrfToken,
        pendingDeviceReset: null,
        reauthenticatedUntil: null,
        expiresAt: null,
        error: null,
      });
    },
    [queryClient],
  );

  const updateUser = useCallback((user: User): void => {
    setState((previous) => ({ ...previous, user }));
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    try {
      await endSession();
    } catch {
      // The session may already be revoked or expired; clear local state regardless.
    }
    setCsrfToken(null);
    queryClient.clear();
    setState(emptyState('unauthenticated'));
    navigate('/signin', { replace: true });
  }, [queryClient]);

  const value = useMemo<SessionContextValue>(
    () => ({
      status: state.status,
      user: state.user,
      csrfToken: state.csrfToken,
      pendingDeviceReset: state.pendingDeviceReset,
      reauthenticatedUntil: state.reauthenticatedUntil,
      expiresAt: state.expiresAt,
      error: state.error,
      establishSession,
      updateUser,
      signOut,
      refresh,
    }),
    [state, establishSession, updateUser, signOut, refresh],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
