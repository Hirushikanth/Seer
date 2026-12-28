import { useEffect, useSyncExternalStore } from 'react';
import { applyTheme, resolveTheme, type ResolvedTheme } from './format';
import type { ThemePreference } from './types';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function subscribeSystemTheme(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(DARK_QUERY).matches;
}

function getServerPrefersDark(): boolean {
  return false;
}

// Resolves the user's theme preference (system/light/dark) with the live OS preference,
// applies it to <html data-theme="..."> and keeps it in sync while preference is "system".
export function useTheme(preference: ThemePreference | undefined | null): ResolvedTheme {
  const prefersDark = useSyncExternalStore(
    subscribeSystemTheme,
    getSystemPrefersDark,
    getServerPrefersDark,
  );
  const resolved = resolveTheme(preference, prefersDark);

  useEffect(() => {
    applyTheme(resolved);
  }, [resolved]);

  return resolved;
}
