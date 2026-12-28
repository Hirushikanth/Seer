import { Alert } from '../../components';
import { apiErrorRequestId } from '../../lib/api-client';
import { accountErrorText, type AccountErrorContext } from './account-errors';

export interface MutationErrorAlertProps {
  readonly error: unknown;
  readonly context: AccountErrorContext;
}

// Form/dialog-level account error (409 conflicts, 429 rate limits, 422 envelopes that could
// not be mapped to a field): assertive alert with friendly copy and the request reference.
export function MutationErrorAlert({ error, context }: MutationErrorAlertProps) {
  const requestId = apiErrorRequestId(error);
  return (
    <Alert variant="error">
      <p>{accountErrorText(error, context)}</p>
      {requestId !== null ? (
        <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
      ) : null}
    </Alert>
  );
}
