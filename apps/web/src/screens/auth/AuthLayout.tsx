import type { ReactNode } from 'react';

export interface AuthLayoutProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}

// Centred card layout for the unauthenticated screens with a single main landmark and h1.
export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  return (
    <main
      id="main-content"
      className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
    >
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <p className="text-xs font-semibold tracking-[0.3em] text-emerald-700 uppercase dark:text-emerald-400">
            Personal finance
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">{title}</h1>
          {subtitle !== undefined ? (
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{subtitle}</p>
          ) : null}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          {children}
        </div>
        {footer !== undefined ? footer : null}
      </div>
    </main>
  );
}
