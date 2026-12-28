// GET /dashboard query validation: optional `month` must be the first day of a calendar month,
// mirroring the budgets query validation (docs/planning/07-API-Contract.md section 7 "Budgets").
import { validateMonth, type ErrorField } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const DASHBOARD_QUERY_FIELDS = ['month'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type ParsedDashboardQuery = {
  month: string | undefined;
};

export function parseDashboardQuery(query: unknown): ParsedDashboardQuery {
  const fieldErrors: ErrorField[] = [];
  let obj: Record<string, unknown>;
  if (query === undefined) {
    obj = {};
  } else if (!isPlainObject(query)) {
    fieldErrors.push({
      path: 'query',
      code: 'INVALID_TYPE',
      message: 'Query parameters must be an object.',
    });
    obj = {};
  } else {
    obj = query;
  }
  const allowed = new Set<string>(DASHBOARD_QUERY_FIELDS);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      fieldErrors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }

  let month: string | undefined;
  const rawMonth = obj['month'];
  if (rawMonth !== undefined) {
    const validation = validateMonth(rawMonth, 'month');
    if (!validation.ok) fieldErrors.push(validation.field);
    else month = validation.value;
  }

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { month };
}
