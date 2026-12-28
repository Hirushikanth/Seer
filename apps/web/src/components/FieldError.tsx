import { cx, ERROR_CLASSES } from './field-utils';

export interface FieldErrorProps {
  readonly id?: string | undefined;
  readonly message?: string | null | undefined;
  readonly className?: string | undefined;
}

// Error identification block: fields reference this element through aria-describedby and set
// aria-invalid on the control (WCAG 3.3.1).
export function FieldError({ id, message, className }: FieldErrorProps) {
  if (message === undefined || message === null || message === '') return null;
  return (
    <p id={id} className={cx(ERROR_CLASSES, className)}>
      {message}
    </p>
  );
}
