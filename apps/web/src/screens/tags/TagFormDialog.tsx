import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Dialog, TextField } from '../../components';
import { apiErrorRequestId, fieldErrorFor } from '../../lib/api-client';
import { tagErrorText } from './tag-error';
import { normalizeTagName } from './tag-name';
import type { Tag } from '../../lib/ledger-types';

export interface TagFormValues {
  readonly name: string;
}

export interface TagFormDialogProps {
  readonly mode: 'create' | 'rename';
  readonly tag?: Tag | undefined;
  readonly onSubmit: (values: TagFormValues) => Promise<void>;
  readonly onClose: () => void;
}

// Create/rename tag dialog. Names are advisory-validated after trim + NFC normalization
// (1-50 code points); the normalized value is sent and the server remains authoritative. Used tags never open this dialog (their rename button is disabled
// and the server refuses with 409 RESOURCE_IN_USE if a stale list lets a submit through).
export function TagFormDialog({ mode, tag, onSubmit, onClose }: TagFormDialogProps) {
  const isRename = mode === 'rename' && tag !== undefined;
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(tag?.name ?? '');
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);

  const nameError = localError ?? fieldErrorFor(submitError, 'name') ?? null;
  const requestId = apiErrorRequestId(submitError);

  const handleSubmit = async (): Promise<void> => {
    if (pending) return;
    const normalized = normalizeTagName(name);
    if (normalized === '') {
      setLocalError('This field is required.');
      setSubmitError(null);
      return;
    }
    if ([...normalized].length > 50) {
      setLocalError('Must be 1-50 characters.');
      setSubmitError(null);
      return;
    }

    setPending(true);
    setLocalError(null);
    setSubmitError(null);
    let saved = false;
    try {
      await onSubmit({ name: normalized });
      saved = true;
    } catch (error) {
      setSubmitError(error);
    } finally {
      setPending(false);
    }
    if (saved) onClose();
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handleSubmit();
  };

  const requestClose = (): void => {
    if (!pending) onClose();
  };

  return (
    <Dialog
      open
      onClose={requestClose}
      title={isRename ? 'Rename tag' : 'New tag'}
      description={
        isRename
          ? 'Renaming is only possible while the tag is unused by any transaction.'
          : 'Tags label entries so you can filter history.'
      }
      initialFocusRef={nameRef}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={requestClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={pending}>
            {isRename ? 'Save name' : 'Create tag'}
          </Button>
        </>
      }
    >
      {submitError !== null ? (
        <Alert variant="error" title="Could not save tag" className="mb-4">
          <p>{tagErrorText(submitError, 'save')}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      <form onSubmit={handleFormSubmit} className="space-y-4" noValidate>
        <TextField
          ref={nameRef}
          label="Tag name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setLocalError(null);
            setSubmitError(null);
          }}
          hint="1-50 characters. Spaces are trimmed and Unicode text is normalized when saved."
          error={nameError}
          autoComplete="off"
        />
      </form>
    </Dialog>
  );
}
