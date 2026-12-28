import { cx } from './field-utils';

export interface SpinnerProps {
  readonly size?: 'sm' | 'md' | 'lg' | undefined;
  /** Visible/announced status text. Pass an empty string for a decorative spinner. */
  readonly label?: string | undefined;
  /** Visually hide the label while keeping it announced (default false). */
  readonly hideLabel?: boolean | undefined;
  readonly className?: string | undefined;
}

const SIZES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'size-4 border-2',
  md: 'size-6 border-2',
  lg: 'size-8 border-4',
};

export function Spinner({ size = 'md', label = 'Loading', hideLabel = false, className }: SpinnerProps) {
  const ring = (
    <span
      aria-hidden="true"
      className={cx(
        'inline-block animate-spin rounded-full border-current border-t-transparent',
        SIZES[size],
      )}
    />
  );
  if (label === '') return ring;
  return (
    <span role="status" className={cx('inline-flex items-center gap-2', className)}>
      {ring}
      <span className={hideLabel ? 'sr-only' : undefined}>{label}</span>
    </span>
  );
}
