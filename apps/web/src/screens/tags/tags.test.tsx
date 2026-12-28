import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPatchIdempotent,
  apiPostIdempotent,
} from '../../lib/api-client';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import TagsScreen from './index';
import type { Tag } from '../../lib/ledger-types';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPatchIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

function tagId(n: number): string {
  return `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
}

const ARCHIVED_AT = '2026-05-01T00:00:00.000Z';

const TRAVEL: Tag = { id: tagId(1), name: 'Travel', archivedAt: null, used: false };
const REIMBURSABLE: Tag = { id: tagId(2), name: 'Reimbursable', archivedAt: null, used: true };
const OLD_PROJECT: Tag = {
  id: tagId(3),
  name: 'Old project',
  archivedAt: ARCHIVED_AT,
  used: false,
};
const TAX_2025: Tag = { id: tagId(4), name: 'Tax 2025', archivedAt: ARCHIVED_AT, used: true };

const ALL_TAGS: readonly Tag[] = [TRAVEL, REIMBURSABLE, OLD_PROJECT, TAX_2025];

function idempotentResult<T>(data: T) {
  return { data, idempotencyKey: 'test-idempotency-key-0001', replayed: false };
}

function renderTags() {
  const queryClient = createTestQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <main>
        <TagsScreen />
      </main>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient, invalidateSpy };
}

async function renderLoaded() {
  const rendered = renderTags();
  await screen.findByRole('heading', { name: 'Active tags' });
  return rendered;
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPatchIdempotent).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
  vi.mocked(apiGet).mockResolvedValue({ items: ALL_TAGS });
});

describe('TagsScreen listing', () => {
  it('shows loading while the list request is pending', () => {
    vi.mocked(apiGet).mockReturnValue(new Promise(() => undefined));
    renderTags();
    expect(screen.getByText('Loading tags…')).toBeInTheDocument();
  });

  it('shows error state with 429 retry messaging and retries', async () => {
    vi.mocked(apiGet)
      .mockRejectedValueOnce(
        new ApiError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many requests.',
          requestId: 'req-list',
          retryAfterSeconds: 9,
        }),
      )
      .mockResolvedValueOnce({ items: ALL_TAGS });
    renderTags();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 9 seconds.');
    expect(alert).toHaveTextContent('Reference: req-list');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Active tags' })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('shows an empty state when no tags exist', async () => {
    vi.mocked(apiGet).mockResolvedValue({ items: [] });
    renderTags();
    expect(await screen.findByRole('heading', { name: 'No tags yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New tag' })).toBeInTheDocument();
  });

  it('lists active and archived tags, shows used state and the free-text safety cue', async () => {
    renderTags();
    await screen.findByRole('heading', { name: 'Active tags' });
    expect(apiGet).toHaveBeenCalledWith('/tags', { query: { includeArchived: true } });

    expect(
      screen.getByText(
        "Don't put passwords, recovery codes, card PINs, full card numbers, or private documents in payee, notes or tags — Seer stores them as plain text.",
      ),
    ).toBeInTheDocument();

    const activeSection = screen
      .getByRole('heading', { name: 'Active tags' })
      .closest('section') as HTMLElement;
    expect(within(activeSection).getByText('Travel')).toBeInTheDocument();
    expect(within(activeSection).getByText('Reimbursable')).toBeInTheDocument();
    expect(within(activeSection).queryByText('Old project')).not.toBeInTheDocument();

    const archivedSection = screen
      .getByRole('heading', { name: 'Archived tags' })
      .closest('section') as HTMLElement;
    expect(within(archivedSection).getByText('Old project')).toBeInTheDocument();
    expect(within(archivedSection).getByText('Tax 2025')).toBeInTheDocument();
    expect(
      within(archivedSection).getByText(
        "Archived tags can't be attached to new entries or edits. Existing transactions keep them.",
      ),
    ).toBeInTheDocument();

    // Used state is visible and explains why rename/delete are disabled.
    expect(screen.getAllByText('In use')).toHaveLength(2);
    expect(screen.getAllByText('Unused')).toHaveLength(2);
    const renameUsed = screen.getByRole('button', { name: 'Rename Reimbursable' });
    const deleteUsed = screen.getByRole('button', { name: 'Delete Reimbursable' });
    expect(renameUsed).toBeDisabled();
    expect(deleteUsed).toBeDisabled();
    const describedBy = renameUsed.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)).toHaveTextContent(
      'In use — rename and delete are unavailable.',
    );
    expect(deleteUsed).toHaveAttribute('aria-describedby', describedBy);
    expect(screen.getByRole('button', { name: 'Archive Reimbursable' })).toBeEnabled();

    // Unused active tags allow rename and delete; archived used tags stay read-only for rename.
    expect(screen.getByRole('button', { name: 'Rename Travel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete Travel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Rename Tax 2025' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Tax 2025' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Unarchive Tax 2025' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Rename Old project' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Unarchive Old project' })).toBeEnabled();

    await expectNoA11yViolations(document.body);
  });
});

describe('TagsScreen create', () => {
  it('creates a tag with the normalized exact payload and refreshes the list', async () => {
    vi.mocked(apiPostIdempotent).mockResolvedValue(
      idempotentResult({ id: tagId(5), name: 'Café', archivedAt: null, used: false }),
    );
    const { invalidateSpy } = await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'New tag' }));
    const dialog = screen.getByRole('dialog', { name: 'New tag' });
    const input = within(dialog).getByLabelText('Tag name');
    expect(input).toHaveFocus();
    // Decomposed input plus surrounding whitespace normalizes to precomposed NFC + trimmed.
    fireEvent.change(input, { target: { value: '  Cafe\u0301  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledWith('/tags', { name: 'Café' }));
    const payload = vi.mocked(apiPostIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['name']);
    expect(typeof payload['name']).toBe('string');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['tags'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Tag created.')).toBeInTheDocument();
  });

  it('validates tag names client-side before calling the API', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'New tag' }));
    const dialog = screen.getByRole('dialog', { name: 'New tag' });
    const input = within(dialog).getByLabelText('Tag name');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    expect(within(dialog).getByText('This field is required.')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    expect(within(dialog).getByText('This field is required.')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'a'.repeat(51) } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    expect(within(dialog).getByText('Must be 1-50 characters.')).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();
  });

  it('shows NAME_TAKEN as an alert and keeps the dialog open', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'NAME_TAKEN',
        message: 'That name is already taken.',
        requestId: 'req-taken',
      }),
    );
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'New tag' }));
    const dialog = screen.getByRole('dialog', { name: 'New tag' });
    fireEvent.change(within(dialog).getByLabelText('Tag name'), { target: { value: 'Travel' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('That tag name is already in use. Choose a different name.');
    expect(alert).toHaveTextContent('Reference: req-taken');
    expect(screen.getByRole('dialog', { name: 'New tag' })).toBeInTheDocument();
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(apiGet).toHaveBeenCalledTimes(1);
  });
});

describe('TagsScreen rename', () => {
  it('renames an unused tag with the exact payload and refreshes the list', async () => {
    vi.mocked(apiPatchIdempotent).mockResolvedValue(
      idempotentResult({ ...TRAVEL, name: 'Trips' }),
    );
    const { invalidateSpy } = await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'Rename Travel' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename tag' });
    const input = within(dialog).getByLabelText('Tag name') as HTMLInputElement;
    expect(input.value).toBe('Travel');
    fireEvent.change(input, { target: { value: ' Trips ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save name' }));

    await waitFor(() =>
      expect(apiPatchIdempotent).toHaveBeenCalledWith(`/tags/${TRAVEL.id}`, { name: 'Trips' }),
    );
    const payload = vi.mocked(apiPatchIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['name']);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['tags'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Tag renamed.')).toBeInTheDocument();
  });

  it('maps server validation field errors onto the tag name', async () => {
    vi.mocked(apiPatchIdempotent).mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          { path: 'name', code: 'INVALID_LENGTH', message: 'Must be 1-50 characters.' },
        ],
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Travel' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename tag' });
    fireEvent.change(within(dialog).getByLabelText('Tag name'), { target: { value: 'Trips' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save name' }));

    expect(await within(dialog).findByText('Must be 1-50 characters.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Tag name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('disables rename/delete for used tags and surfaces 409 RESOURCE_IN_USE on stale flows', async () => {
    const { invalidateSpy } = await renderLoaded();

    // Used tags expose disabled affordances visually and programmatically.
    const renameUsed = screen.getByRole('button', { name: 'Rename Reimbursable' });
    const deleteUsed = screen.getByRole('button', { name: 'Delete Reimbursable' });
    expect(renameUsed).toBeDisabled();
    expect(deleteUsed).toBeDisabled();
    fireEvent.click(renameUsed);
    fireEvent.click(deleteUsed);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiPatchIdempotent).not.toHaveBeenCalled();
    expect(apiDeleteIdempotent).not.toHaveBeenCalled();

    // Stale list: the tag looks unused locally but the server refuses the rename with 409.
    vi.mocked(apiPatchIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'RESOURCE_IN_USE',
        message: 'Tag is in use.',
        requestId: 'req-rename-409',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rename Travel' }));
    let dialog = screen.getByRole('dialog', { name: 'Rename tag' });
    fireEvent.change(within(dialog).getByLabelText('Tag name'), { target: { value: 'Trips' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save name' }));
    let alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      "This tag is used on at least one transaction, so it can't be renamed. You can archive it instead.",
    );
    expect(alert).toHaveTextContent('Reference: req-rename-409');
    expect(invalidateSpy).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Stale delete flow on an unused-looking tag is refused with 409 RESOURCE_IN_USE too.
    vi.mocked(apiDeleteIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'RESOURCE_IN_USE',
        message: 'Tag is in use.',
        requestId: 'req-delete-409',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete Old project' }));
    dialog = screen.getByRole('dialog', { name: 'Delete Old project?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete tag' }));
    alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      "This tag is used on at least one transaction, so it can't be deleted. You can archive it instead.",
    );
    expect(alert).toHaveTextContent('Reference: req-delete-409');
    expect(apiDeleteIdempotent).toHaveBeenCalledWith(`/tags/${OLD_PROJECT.id}`);
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Delete Old project?' })).toBeInTheDocument();
  });
});

describe('TagsScreen archive, unarchive and delete', () => {
  it('archives and unarchives tags with idempotent POSTs and refreshes the list', async () => {
    vi.mocked(apiPostIdempotent)
      .mockResolvedValueOnce(
        idempotentResult({ ...TRAVEL, archivedAt: '2026-12-28T00:00:00.000Z' }),
      )
      .mockResolvedValueOnce(idempotentResult({ ...OLD_PROJECT, archivedAt: null }));
    const { invalidateSpy } = await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'Archive Travel' }));
    let dialog = screen.getByRole('dialog', { name: 'Archive Travel?' });
    expect(within(dialog).getByText(/Archived tags can't be attached to new entries/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive tag' }));
    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(`/tags/${TRAVEL.id}/archive`),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenLastCalledWith({ queryKey: ['tags'] });

    fireEvent.click(screen.getByRole('button', { name: 'Unarchive Old project' }));
    dialog = screen.getByRole('dialog', { name: 'Unarchive Old project?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unarchive tag' }));
    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(`/tags/${OLD_PROJECT.id}/unarchive`),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiGet).toHaveBeenCalledTimes(3);
  });

  it('deletes an unused tag and refetches the list', async () => {
    vi.mocked(apiDeleteIdempotent).mockResolvedValue({
      data: undefined,
      idempotencyKey: 'test-idempotency-key-0001',
      replayed: false,
    });
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Old project' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Old project?' });
    expect(within(dialog).getByText(/Only tags that are not used/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete tag' }));

    await waitFor(() => expect(apiDeleteIdempotent).toHaveBeenCalledWith(`/tags/${OLD_PROJECT.id}`));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['tags'] });
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Tag deleted.')).toBeInTheDocument();
  });

  it('shows 429 retry-after messaging when a mutation is rate limited', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429',
        retryAfterSeconds: 12,
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Archive Travel' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive Travel?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive tag' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 12 seconds.');
    expect(alert).toHaveTextContent('Reference: req-429');
  });
});

describe('TagsScreen accessibility', () => {
  it('has no axe violations on the list or rename dialog and traps keyboard focus', async () => {
    await renderLoaded();
    await expectNoA11yViolations(document.body);

    const trigger = screen.getByRole('button', { name: 'Rename Travel' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Rename tag' });
    expect(within(dialog).getByLabelText('Tag name')).toHaveFocus();
    await expectNoA11yViolations(document.body);

    const close = within(dialog).getByRole('button', { name: 'Close dialog' });
    const save = within(dialog).getByRole('button', { name: 'Save name' });
    save.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();
    close.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(save).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
