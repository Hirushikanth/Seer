import { useId, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { TextField } from '../../../components/TextField';
import {
  apiErrorRequestId,
  isApiError,
  setCsrfToken,
} from '../../../lib/api-client';
import { useSession } from '../../../lib/session-context';
import { validateSigninPassword } from '../../../lib/validation';
import { reauthenticate } from './security-api';
import { WRONG_CURRENT_PASSWORD_MESSAGE, securityErrorMessage } from './security-helpers';

export interface ReauthDialogProps {
  readonly open: boolean;
  readonly title?: string | undefined;
  readonly description: string;
  readonly confirmLabel?: string | undefined;
  readonly onCancel: () => void;
  /** Called after POST /session/reauth succeeds; the CSRF token is rotated and session refreshed. */
  readonly onReauthenticated: () => void | Promise<void>;
}

// Re-enter-password gate for Session + reauth routes (POST /session/reauth). On success the
// response's rotated CSRF token is stored immediately and GET /session is refreshed before the
// caller retries the gated operation. Focus starts on Cancel; Escape cancels unless submitting.
export function ReauthDialog({
  open,
  title = 'Re-enter your password',
  description,
  confirmLabel = 'Confirm password',
  onCancel,
  onReauthenticated,
}: ReauthDialogProps) {
  const session = useSession();
  const formId = `reauth-form-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);

  function closeDialog(): void {
    if (submitting) return;
    setPassword('');
    setPasswordError(null);
    setFormError(null);
    onCancel();
  }

  async function handleSubmit(event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault();
    if (submitting) return;
    setFormError(null);
    const check = validateSigninPassword(password);
    if (!check.ok) {
      setPasswordError(
        password === '' ? 'This field is required.' : 'Password must be 1-256 characters.',
      );
      return;
    }
    setPasswordError(null);
    setSubmitting(true);
    try {
      const result = await reauthenticate({ password });
      setCsrfToken(result.csrfToken);
      await session.refresh();
      setPassword('');
      setPasswordError(null);
      setFormError(null);
      await onReauthenticated();
    } catch (error) {
      if (isApiError(error) && error.code === 'INVALID_CREDENTIALS') {
        setPasswordError(WRONG_CURRENT_PASSWORD_MESSAGE);
      } else if (isApiError(error) && error.code === 'VALIDATION_FAILED' && error.fields.length > 0) {
        const field = error.fields.find((entry) => entry.path === 'password');
        if (field !== undefined) setPasswordError(field.message);
        else setFormError(error);
      } else {
        setFormError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const requestId = apiErrorRequestId(formError);

  return (
    <Dialog
      open={open}
      onClose={closeDialog}
      title={title}
      description={description}
      initialFocusRef={cancelRef}
      size="sm"
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={closeDialog} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={submitting}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
        className="space-y-4"
      >
        {formError !== null ? (
          <Alert variant="error" title="Could not confirm your password">
            <p>{securityErrorMessage(formError, 'Could not confirm your password. Please try again.')}</p>
            {requestId !== null ? (
              <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
            ) : null}
          </Alert>
        ) : null}
        <TextField
          label="Current password"
          name="reauthPassword"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            setPasswordError(null);
            setFormError(null);
          }}
          error={passwordError}
          hint="Confirm your password to continue. Reconfirmation lasts 15 minutes."
          disabled={submitting}
          required
        />
      </form>
    </Dialog>
  );
}
