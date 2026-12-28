import { Alert } from '../../components';
import { apiErrorRequestId } from '../../lib/api-client';
import { rateErrorText, type RateErrorContext } from './rate-payload';

export interface MutationErrorAlertProps {
  readonly error: unknown;
  readonly context: RateErrorContext;
}

// Form/dialog-level manual-rate error (409 RATE_EXISTS, 429 shared limit, 404 on delete,
// unmatched 422 envelopes): assertive alert with friendly copy and the request reference.
export function MutationErrorAlert({ error, context }: MutationErrorAlertProps) {
  const requestId = apiErrorRequestId(error);
  return (
    <Alert variant="error">
      <p>{rateErrorText(error, context)}</p>
      {requestId !== null ? (
        <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
      ) : null}
    </Alert>
  );
}
