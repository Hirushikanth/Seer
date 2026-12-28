// Router-bound UI: Link renders a real anchor (keyboard, middle-click, open-in-new-tab stay
// native) and Routes renders the first matching route from the route table.
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react';
import { matchPath, navigate, toHref, useLocation, type AppRoute } from '../lib/router';

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  readonly to: string;
  readonly replace?: boolean | undefined;
}

export function Link({ to, replace = false, onClick, children, ...rest }: LinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigate(to, { replace });
  };
  return (
    <a href={toHref(to)} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}

export interface RoutesProps {
  readonly routes: readonly AppRoute[];
  readonly fallback?: ReactNode;
}

/** Renders the first route whose path matches the current location, else the fallback. */
export function Routes({ routes, fallback = null }: RoutesProps) {
  const { path } = useLocation();
  for (const route of routes) {
    if (matchPath(route.path, path) !== null) {
      const Component = route.component;
      return <Component />;
    }
  }
  return <>{fallback}</>;
}
