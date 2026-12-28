import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { Link, Routes } from '../components/Router';
import { matchPath, navigate, parseHash, useLocation } from './router';

function Probe() {
  const location = useLocation();
  return (
    <dl>
      <dt>path</dt>
      <dd data-testid="path">{location.path}</dd>
      <dt>query</dt>
      <dd data-testid="query">{location.query.get('q') ?? ''}</dd>
    </dl>
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('parseHash', () => {
  it('normalises hash paths and keeps the query', () => {
    expect(parseHash('')).toEqual({ path: '/', search: '' });
    expect(parseHash('#')).toEqual({ path: '/', search: '' });
    expect(parseHash('#/accounts')).toEqual({ path: '/accounts', search: '' });
    expect(parseHash('#accounts/')).toEqual({ path: '/accounts', search: '' });
    expect(parseHash('#/history?q=coffee&page=2')).toEqual({
      path: '/history',
      search: '?q=coffee&page=2',
    });
    expect(parseHash('#//a//b/')).toEqual({ path: '/a/b', search: '' });
  });
});

describe('matchPath', () => {
  it('matches exact paths', () => {
    expect(matchPath('/accounts', '/accounts')).toEqual({ params: {} });
    expect(matchPath('/accounts', '/accounts/1')).toBeNull();
    expect(matchPath('/accounts', '/categories')).toBeNull();
    expect(matchPath('/', '/')).toEqual({ params: {} });
  });

  it('captures named and wildcard segments', () => {
    expect(matchPath('/accounts/:id', '/accounts/abc')).toEqual({ params: { id: 'abc' } });
    expect(matchPath('/accounts/:id/edit', '/accounts/abc/edit')).toEqual({ params: { id: 'abc' } });
    expect(matchPath('/accounts/:id', '/accounts/abc/edit')).toBeNull();
    expect(matchPath('/accounts/*', '/accounts/abc/edit')).toEqual({ params: { '*': 'abc/edit' } });
  });
});

describe('router navigation', () => {
  it('reads deep links from the initial hash', () => {
    window.location.hash = '#/history?q=coffee';
    render(<Probe />);
    expect(screen.getByTestId('path')).toHaveTextContent('/history');
    expect(screen.getByTestId('query')).toHaveTextContent('coffee');
  });

  it('navigates with pushState and updates subscribers', () => {
    render(<Probe />);
    expect(screen.getByTestId('path')).toHaveTextContent('/');
    act(() => navigate('/accounts'));
    expect(window.location.hash).toBe('#/accounts');
    expect(screen.getByTestId('path')).toHaveTextContent('/accounts');
  });

  it('supports replace navigation without adding a history entry', () => {
    render(<Probe />);
    const lengthBefore = window.history.length;
    act(() => navigate('/signin', { replace: true }));
    expect(window.location.hash).toBe('#/signin');
    expect(screen.getByTestId('path')).toHaveTextContent('/signin');
    expect(window.history.length).toBe(lengthBefore);
  });

  it('responds to external hash changes (hashchange event)', () => {
    render(<Probe />);
    act(() => {
      window.location.hash = '#/drafts';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/drafts');
  });

  it('Link renders a real anchor and navigates on click', () => {
    render(
      <div>
        <Probe />
        <Link to="/categories?q=EXPENSE">Categories</Link>
      </div>,
    );
    const link = screen.getByRole('link', { name: 'Categories' });
    expect(link).toHaveAttribute('href', '#/categories?q=EXPENSE');
    fireEvent.click(link);
    expect(screen.getByTestId('path')).toHaveTextContent('/categories');
    expect(screen.getByTestId('query')).toHaveTextContent('EXPENSE');
  });

  it('Routes renders the matching component or the fallback', () => {
    window.location.hash = '#/tags';
    const { rerender } = render(
      <Routes
        routes={[
          { path: '/accounts', component: () => <p>Accounts screen</p> },
          { path: '/tags', component: () => <p>Tags screen</p> },
        ]}
        fallback={<p>Not found</p>}
      />,
    );
    expect(screen.getByText('Tags screen')).toBeInTheDocument();
    act(() => navigate('/missing'));
    rerender(
      <Routes
        routes={[{ path: '/tags', component: () => <p>Tags screen</p> }]}
        fallback={<p>Not found</p>}
      />,
    );
    expect(screen.getByText('Not found')).toBeInTheDocument();
  });
});
