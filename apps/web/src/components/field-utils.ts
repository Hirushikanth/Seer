// Shared class strings and id wiring for labelled form controls. Tailwind classes only:
// no inline styles anywhere, so the strict CSP (style-src 'self') is satisfied.
import { useId } from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(' ');
}

export const LABEL_CLASSES = 'block text-sm font-medium text-slate-800 dark:text-slate-200';

// aria-invalid drives the error border; focus-visible supplies the 3:1 focus indicator.
export const INPUT_CLASSES =
  'block w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 aria-invalid:border-red-700 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-slate-900 dark:disabled:bg-slate-900 dark:disabled:text-slate-400 dark:aria-invalid:border-red-400';

export const HINT_CLASSES = 'text-sm text-slate-600 dark:text-slate-400';
export const ERROR_CLASSES = 'text-sm font-medium text-red-700 dark:text-red-400';

export interface FieldIds {
  readonly inputId: string;
  readonly hintId: string | undefined;
  readonly errorId: string | undefined;
  readonly describedBy: string | undefined;
}

// Generates stable ids and an aria-describedby string referencing the hint and error text.
export function useFieldIds(
  providedId: string | undefined,
  hint: string | undefined,
  error: string | null | undefined,
): FieldIds {
  const reactId = useId();
  const safeId = reactId.replace(/[^A-Za-z0-9_-]/g, '');
  const inputId = providedId ?? `field-${safeId}`;
  const hasHint = hint !== undefined && hint !== '';
  const hasError = error !== undefined && error !== null && error !== '';
  const hintId = hasHint ? `${inputId}-hint` : undefined;
  const errorId = hasError ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter((value): value is string => value !== undefined).join(' ');
  return {
    inputId,
    hintId,
    errorId,
    describedBy: describedBy === '' ? undefined : describedBy,
  };
}
