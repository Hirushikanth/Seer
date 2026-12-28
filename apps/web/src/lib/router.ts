// Minimal hash-based router. Hash URLs need no server rewrites in dev or preview, work as
// deep links on any static host, and keep native anchor semantics (open in new tab, back/
// forward). Routes are exact paths; ':param' and trailing '*' segments are supported by
// matchPath for future detail routes (screens read the location with useLocation()).
// The Link and Routes components live in src/components/Router.tsx.
import { useMemo, useSyncExternalStore, type ComponentType } from 'react';

export interface RouteLocation {
  /** Normalised path starting with "/" (e.g. "/accounts"); "/" at the root. */
  readonly path: string;
  /** Raw query string including "?", or "". */
  readonly search: string;
  readonly query: URLSearchParams;
  /** Raw window.location.hash. */
  readonly hash: string;
}

export interface NavigateOptions {
  readonly replace?: boolean;
}

const LOCATION_EVENT = 'seer:locationchange';

function readHash(): string {
  return typeof window === 'undefined' ? '' : window.location.hash;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  window.addEventListener('popstate', onChange);
  window.addEventListener(LOCATION_EVENT, onChange);
  return () => {
    window.removeEventListener('hashchange', onChange);
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(LOCATION_EVENT, onChange);
  };
}

/** Splits a raw hash ("#/accounts?id=1") into a normalised path and query string. */
export function parseHash(hash: string): { path: string; search: string } {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const queryIndex = raw.indexOf('?');
  let path = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const search = queryIndex >= 0 ? raw.slice(queryIndex) : '';
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/\/{2,}/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return { path: path === '' ? '/' : path, search };
}

/** Converts an app path such as "/accounts?x=1" to its href form "#/accounts?x=1". */
export function toHref(to: string): string {
  const withoutHash = to.startsWith('#') ? to.slice(1) : to;
  const withSlash = withoutHash.startsWith('/') ? withoutHash : `/${withoutHash}`;
  return `#${withSlash === '' ? '/' : withSlash}`;
}

/** Imperative navigation; updates the hash via pushState/replaceState and notifies listeners. */
export function navigate(to: string, options: NavigateOptions = {}): void {
  if (typeof window === 'undefined') return;
  const target = toHref(to);
  const current = window.location.hash === '' ? '#' : window.location.hash;
  if (target === current) return;
  if (options.replace === true) {
    window.history.replaceState(null, '', target);
  } else {
    window.history.pushState(null, '', target);
  }
  window.dispatchEvent(new Event(LOCATION_EVENT));
}

export function useLocation(): RouteLocation {
  const hash = useSyncExternalStore(subscribe, readHash, () => '');
  return useMemo(() => {
    const { path, search } = parseHash(hash);
    return { path, search, query: new URLSearchParams(search), hash };
  }, [hash]);
}

export function useNavigate(): (to: string, options?: NavigateOptions) => void {
  return navigate;
}

export interface RouteMatch {
  readonly params: Readonly<Record<string, string>>;
}

/** Matches a route pattern against a path. Supports ":name" and a trailing "*" segment. */
export function matchPath(pattern: string, path: string): RouteMatch | null {
  const patternParts = pattern.split('/').filter((part) => part !== '');
  const pathParts = path.split('/').filter((part) => part !== '');
  const params: Record<string, string> = {};
  let index = 0;
  for (; index < patternParts.length; index += 1) {
    const patternPart = patternParts[index] ?? '';
    if (patternPart === '*') {
      params['*'] = pathParts.slice(index).map(decodeURIComponent).join('/');
      return { params };
    }
    const pathPart = pathParts[index];
    if (pathPart === undefined) return null;
    if (patternPart.startsWith(':')) {
      params[patternPart.slice(1)] = decodeURIComponent(pathPart);
    } else if (patternPart !== pathPart) {
      return null;
    }
  }
  if (index !== pathParts.length) return null;
  return { params };
}

export interface AppRoute {
  readonly path: string;
  readonly component: ComponentType;
}
