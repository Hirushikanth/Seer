import { useId, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { TextField } from '../../../components/TextField';
import {
  apiErrorRequestId,
  isApiError,
} from '../../../lib/api-client';
import { validateSigninPassword } from '../../../lib/validation';
import { RecoveryCodesPanel } from '../../auth/RecoveryCodesPanel';
import { regenerateRecoveryCodes } from './security-api';
import {
  WRONG_CURRENT_PASSWORD_MESSAGE,
  securityErrorMessage,
} from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

// Regenerate recovery codes (POST /security/recovery-codes with PasswordConfirm). A danger-zone
// confirmation asks for the current password; the response's new codes replace every old code
// immediately and are shown once through the existing RecoveryCodesPanel.
export function RecoveryCodesSection() {
  const formId = `recovery-codes-form-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function closeDialog(): void {
    if (submitting) return;
    setOpen(false);
    setPassword('');
    setPasswordError(null);
    setFormError(null);
  }

  async function handleConfirm(event?: FormEvent<HTMLFormElement>): Promise<void> {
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
      const result = await regenerateRecoveryCodes({ password });
      setOpen(false);
      setPassword('');
      setPasswordError(null);
      setNotice(null);
      setCodes(result.recoveryCodes);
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
    <section aria-labelledby="security-recovery-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-recovery-heading" className="text-lg font-semibold">
          Recovery codes
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Recovery codes are your way back in if you forget your password. Each code works once.
          Regenerating replaces every code immediately.
        </p>
      </div>

      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {codes !== null ? (
        <RecoveryCodesPanel
          codes={codes}
          intro={
            <p>
              These 10 new recovery codes replace every previous code. Old codes no longer work.
              Save them somewhere safe and offline; they are shown only once.
            </p>
          }
          continueLabel="Done"
          onContinue={() => {
            setCodes(null);
            setNotice('Recovery codes regenerated.');
          }}
        />
      ) : (
        <div className="rounded-lg border border-red-300 bg-red-50 p-3 dark:border-red-700 dark:bg-red-950">
          <p className="text-sm font-semibold text-red-950 dark:text-red-100">
            Regenerate recovery codes
          </p>
          <p className="mt-1 text-sm text-red-950 dark:text-red-100">
            Every existing recovery code stops working as soon as you confirm. You will see the new
            set once.
          </p>
          <Button
            variant="danger"
            className="mt-3"
            onClick={() => {
              setNotice(null);
              setPassword('');
              setPasswordError(null);
              setFormError(null);
              setOpen(true);
            }}
          >
            Regenerate recovery codes
          </Button>
        </div>
      )}

      <Dialog
        open={open}
        onClose={closeDialog}
        title="Regenerate recovery codes?"
        description="Re-enter your password to confirm. Every existing recovery code will stop working immediately."
        initialFocusRef={cancelRef}
        size="sm"
        footer={
          <>
            <Button
              ref={cancelRef}
              variant="secondary"
              onClick={closeDialog}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="danger"
              loading={submitting}
            >
              Regenerate codes
            </Button>
          </>
        }
      >
        <form
          id={formId}
          onSubmit={(event) => void handleConfirm(event)}
          noValidate
          className="space-y-4"
        >
          {formError !== null ? (
            <Alert variant="error" title="Could not regenerate recovery codes">
              <p>
                {securityErrorMessage(
                  formError,
                  'Could not regenerate recovery codes. Please try again.',
                )}
              </p>
              {requestId !== null ? (
                <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
              ) : null}
            </Alert>
          ) : null}
          <TextField
            label="Current password"
            name="confirmPassword"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setPasswordError(null);
              setFormError(null);
            }}
            error={passwordError}
            hint="Your current password, not a recovery code."
            disabled={submitting}
            required
          />
        </form>
      </Dialog>
    </section>
  );
}
