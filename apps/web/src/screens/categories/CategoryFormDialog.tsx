import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Dialog, Select, TextField } from '../../components';
import { apiErrorRequestId, fieldErrorFor } from '../../lib/api-client';
import { categoryErrorText } from './category-error';
import { parentOptionsFor } from './category-tree';
import type { Category, CategoryKind } from '../../lib/ledger-types';

export interface CategoryFormValues {
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
}

export interface CategoryFormDialogProps {
  readonly mode: 'create' | 'edit';
  readonly categories: readonly Category[];
  readonly category?: Category | undefined;
  readonly onSubmit: (values: CategoryFormValues) => Promise<void>;
  readonly onClose: () => void;
}

interface LocalErrors {
  name?: string | undefined;
  parentId?: string | undefined;
  kind?: string | undefined;
}

const KIND_OPTIONS = [
  { value: 'EXPENSE', label: 'Expense' },
  { value: 'INCOME', label: 'Income' },
] as const;

// Create/edit custom category dialog. Built-ins never reach this dialog (no edit affordance).
// Kind is editable but only succeeds while the category is unused; 409 CATEGORY_IN_USE is
// surfaced plainly. The parent picker offers same-kind categories only and excludes the
// category itself plus every descendant (server backstops with CATEGORY_CYCLE).
export function CategoryFormDialog({
  mode,
  categories,
  category,
  onSubmit,
  onClose,
}: CategoryFormDialogProps) {
  const isEdit = mode === 'edit' && category !== undefined;
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(category?.name ?? '');
  const [kind, setKind] = useState<CategoryKind>(category?.kind ?? 'EXPENSE');
  const [parentId, setParentId] = useState<string>(category?.parentId ?? '');
  const [localErrors, setLocalErrors] = useState<LocalErrors>({});
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);

  const allowArchivedParents = category !== undefined && category.archivedAt !== null;
  const parentOptions = parentOptionsFor(categories, {
    kind,
    excludeId: category?.id,
    allowArchived: allowArchivedParents,
  });

  const nameError = localErrors.name ?? fieldErrorFor(submitError, 'name') ?? null;
  const parentError = localErrors.parentId ?? fieldErrorFor(submitError, 'parentId') ?? null;
  const kindError = localErrors.kind ?? fieldErrorFor(submitError, 'kind') ?? null;
  const requestId = apiErrorRequestId(submitError);

  const clearServerError = (): void => {
    setSubmitError(null);
  };

  const handleKindChange = (next: CategoryKind): void => {
    setKind(next);
    // A parent must share the category's kind, so a previous selection no longer applies.
    setParentId('');
    setLocalErrors({});
    clearServerError();
  };

  const handleSubmit = async (): Promise<void> => {
    if (pending) return;
    const trimmedName = name.trim();
    const errors: LocalErrors = {};
    if (trimmedName === '') {
      errors.name = 'This field is required.';
    } else if ([...trimmedName].length > 100) {
      errors.name = 'Must be 1-100 characters.';
    }
    if (parentId !== '' && !parentOptions.some((option) => option.value === parentId)) {
      errors.parentId = 'Choose a valid parent category.';
    }
    if (Object.keys(errors).length > 0) {
      setLocalErrors(errors);
      clearServerError();
      return;
    }

    setPending(true);
    setLocalErrors({});
    clearServerError();
    let saved = false;
    try {
      await onSubmit({
        name: trimmedName,
        kind,
        parentId: parentId === '' ? null : parentId,
      });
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
      title={isEdit ? 'Edit category' : 'New category'}
      description={
        isEdit
          ? 'Rename the category or move it under a different parent.'
          : 'Custom categories can be renamed, moved, archived or deleted later.'
      }
      initialFocusRef={nameRef}
      footer={
        <>
          <Button variant="secondary" onClick={requestClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={pending}>
            {isEdit ? 'Save changes' : 'Create category'}
          </Button>
        </>
      }
    >
      {submitError !== null ? (
        <Alert variant="error" title="Could not save category" className="mb-4">
          <p>{categoryErrorText(submitError, 'save')}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      <form onSubmit={handleFormSubmit} className="space-y-4" noValidate>
        <TextField
          ref={nameRef}
          label="Name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setLocalErrors((previous) => ({ ...previous, name: undefined }));
            clearServerError();
          }}
          hint="1-100 characters."
          error={nameError}
          autoComplete="off"
        />
        <Select
          label="Kind"
          value={kind}
          onChange={(event) => handleKindChange(event.target.value as CategoryKind)}
          options={KIND_OPTIONS}
          error={kindError}
          hint={
            isEdit
              ? 'Changing the kind is only allowed while the category has no entries, subcategories or budgets.'
              : undefined
          }
        />
        <Select
          label="Parent category"
          value={parentId}
          onChange={(event) => {
            setParentId(event.target.value);
            setLocalErrors((previous) => ({ ...previous, parentId: undefined }));
            clearServerError();
          }}
          placeholder="No parent (top level)"
          options={parentOptions}
          error={parentError}
          hint="Optional. Only categories of the same kind are listed."
        />
      </form>
    </Dialog>
  );
}
