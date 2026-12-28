import { Alert } from '../../components';
import { apiErrorRequestId } from '../../lib/api-client';
import { budgetErrorText, type BudgetErrorContext } from './budget-payload';

export interface MutationErrorAlertProps {
  readonly error: unknown;
  readonly context: BudgetErrorContext;
}

// Form/dialog-level budget error (409 conflicts, 429 rate limits, 422 envelopes that could
// not be mapped to a field): assertive alert with friendly copy and the request reference.
export function MutationErrorAlert({ error, context }: MutationErrorAlertProps) {
  const requestId = apiErrorRequestId(error);
  return (
    <Alert variant="error">
      <p>{budgetErrorText(error, context)}</p>
      {requestId !== null ? (
        <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
      ) : null}
    </Alert>
  );
}
