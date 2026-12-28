import { Alert } from '../../components/Alert';
import { apiErrorRequestId } from '../../lib/api-client';
import { authErrorText, type AuthErrorTextOptions } from './auth-error-text';

export interface AuthErrorProps {
  readonly error: unknown;
  readonly invalidCredentialsText?: string | undefined;
  readonly className?: string | undefined;
}

// Form-level auth error block: assertive alert with friendly copy and the request reference.
export function AuthError({ error, invalidCredentialsText, className }: AuthErrorProps) {
  const options: AuthErrorTextOptions =
    invalidCredentialsText === undefined ? {} : { invalidCredentials: invalidCredentialsText };
  const text = authErrorText(error, options);
  const requestId = apiErrorRequestId(error);
  return (
    <div className={className}>
      <Alert variant="error">
        <p>{text}</p>
        {requestId !== null ? (
          <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
        ) : null}
      </Alert>
    </div>
  );
}
