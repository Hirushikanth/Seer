import type { ReactNode } from 'react';
import { apiErrorMessage, apiErrorRequestId, describeRateLimit, isApiError } from '../lib/api-client';
import { Alert } from './Alert';
import { Button } from './Button';
import { cx } from './field-utils';
import { Spinner } from './Spinner';

export interface LoadingStateProps {
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

export function LoadingState({ label = 'Loading', className }: LoadingStateProps) {
  return (
    <div className={cx('flex items-center justify-center px-4 py-10 text-slate-700 dark:text-slate-300', className)}>
      <Spinner size="md" label={label} />
    </div>
  );
}

export interface EmptyStateProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ReactNode;
  readonly className?: string | undefined;
}

export function EmptyState({ title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cx(
        'rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center dark:border-slate-700 dark:bg-slate-900',
        className,
      )}
    >
      <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
      {description !== undefined ? (
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{description}</p>
      ) : null}
      {action !== undefined ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  /** Any thrown value, usually an ApiError from the API client. */
  readonly error: unknown;
  readonly title?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly retryLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function ErrorState({
  error,
  title = 'Something went wrong',
  onRetry,
  retryLabel = 'Try again',
  className,
}: ErrorStateProps) {
  const message =
    isApiError(error) && error.status === 429 ? describeRateLimit(error) : apiErrorMessage(error);
  const requestId = apiErrorRequestId(error);
  return (
    <div className={cx('space-y-3', className)}>
      <Alert variant="error" title={title}>
        <p>{message}</p>
        {requestId !== null ? (
          <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
        ) : null}
      </Alert>
      {onRetry !== undefined ? (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
