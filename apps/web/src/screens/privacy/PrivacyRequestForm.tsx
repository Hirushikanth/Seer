import { useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Textarea } from '../../components/Textarea';
import { TextField } from '../../components/TextField';
import {
  apiErrorMessage,
  apiErrorRequestId,
  describeRateLimit,
  isApiError,
} from '../../lib/api-client';
import { submitPrivacyRequest } from './privacy-api';
import {
  validatePrivacyRequest,
  type PrivacyFieldErrors,
} from './privacy-validation';

type FieldErrors = PrivacyFieldErrors;

function privacyErrorMessage(error: unknown): string {
  if (isApiError(error) && (error.status === 429 || error.code === 'RATE_LIMITED')) {
    return describeRateLimit(error);
  }
  return apiErrorMessage(error, 'Could not send your privacy request. Please try again.');
}

// Public privacy contact form (POST /privacy-requests). No account or session is required.
// Shows validation, server field errors, 429 Retry-After messaging and a success state that
// promises a response within one month.
export function PrivacyRequestForm() {
  const [contact, setContact] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState(false);

  function clearError(field: keyof FieldErrors): void {
    setErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function resetForm(): void {
    setContact('');
    setMessage('');
    setErrors({});
    setFormError(null);
    setAccepted(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);
    const nextErrors = validatePrivacyRequest(contact, message);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const result = await submitPrivacyRequest({ contact, message });
      if (result.accepted) {
        setAccepted(true);
      } else {
        setFormError(new Error('The request was not accepted. Please try again.'));
      }
    } catch (error) {
      if (isApiError(error) && error.status === 422 && error.fields.length > 0) {
        const mapped: FieldErrors = {};
        for (const field of error.fields) {
          if (field.path === 'contact') {
            if (mapped.contact === undefined) mapped.contact = field.message;
          } else if (field.path === 'message') {
            if (mapped.message === undefined) mapped.message = field.message;
          }
        }
        if (Object.keys(mapped).length > 0) {
          setErrors(mapped);
        } else {
          setFormError(error);
        }
      } else {
        setFormError(error);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (accepted) {
    return (
      <div className="space-y-3">
        <Alert variant="success" title="Privacy request accepted">
          <p>Your privacy request has been accepted. We aim to respond within one month.</p>
          <p className="mt-1">No account is required for this form and no account was created.</p>
        </Alert>
        <Button variant="secondary" onClick={resetForm}>
          Send another request
        </Button>
      </div>
    );
  }

  const requestId = apiErrorRequestId(formError);

  return (
    <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
      {formError !== null ? (
        <Alert variant="error" title="Could not send your privacy request">
          <p>{privacyErrorMessage(formError)}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      <TextField
        label="Contact details"
        name="contact"
        value={contact}
        onChange={(event) => {
          setContact(event.target.value);
          clearError('contact');
        }}
        hint="1–200 characters. Tell us how to reply, such as an email address or phone number."
        error={errors.contact ?? null}
        autoComplete="off"
        required
      />
      <Textarea
        label="Message"
        name="message"
        rows={6}
        value={message}
        onChange={(event) => {
          setMessage(event.target.value);
          clearError('message');
        }}
        hint="1–4000 characters. Do not include passwords, recovery codes or sensitive identity documents."
        error={errors.message ?? null}
        required
      />
      <Button type="submit" loading={submitting}>
        Send privacy request
      </Button>
    </form>
  );
}
