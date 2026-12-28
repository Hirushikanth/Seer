// Tags screen (#/tags): create, rename while unused, archive/unarchive and delete unused.
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  cx,
} from '../../components';
import { TagConfirmDialog } from './TagConfirmDialog';
import { TagFormDialog, type TagFormValues } from './TagFormDialog';
import {
  TAGS_QUERY_KEY,
  archiveTag,
  createTag,
  deleteTag,
  renameTag,
  unarchiveTag,
  useTags,
} from './tags-api';
import type { Tag } from '../../lib/ledger-types';

// README "Short hint on entry surfaces" copy for tag names.
const FREE_TEXT_CUE =
  "Don't put passwords, recovery codes, card PINs, full card numbers, or private documents in payee, notes or tags — Seer stores them as plain text.";

type TagDialog =
  | { readonly mode: 'create' }
  | { readonly mode: 'rename'; readonly tag: Tag }
  | { readonly mode: 'archive'; readonly tag: Tag }
  | { readonly mode: 'unarchive'; readonly tag: Tag }
  | { readonly mode: 'delete'; readonly tag: Tag };

type BadgeTone = 'used' | 'unused' | 'archived';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  used: 'border-sky-300 bg-sky-50 text-sky-950 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-100',
  unused:
    'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
  archived:
    'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200',
};

function Badge({ tone, children }: { readonly tone: BadgeTone; readonly children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
        BADGE_CLASSES[tone],
      )}
    >
      {children}
    </span>
  );
}

interface TagActionHandlers {
  readonly onRename: (tag: Tag) => void;
  readonly onArchive: (tag: Tag) => void;
  readonly onUnarchive: (tag: Tag) => void;
  readonly onDelete: (tag: Tag) => void;
}

function TagRow({
  tag,
  onRename,
  onArchive,
  onUnarchive,
  onDelete,
}: TagActionHandlers & { readonly tag: Tag }) {
  const usedNoteId = `tag-used-${tag.id}`;
  const usedDescription = tag.used ? usedNoteId : undefined;
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {tag.name}
          </span>
          <Badge tone={tag.used ? 'used' : 'unused'}>{tag.used ? 'In use' : 'Unused'}</Badge>
          {tag.archivedAt !== null ? <Badge tone="archived">Archived</Badge> : null}
        </div>
        {tag.used ? (
          <p id={usedNoteId} className="text-xs text-slate-600 dark:text-slate-400">
            In use — rename and delete are unavailable. You can archive it instead.
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Rename ${tag.name}`}
          aria-describedby={usedDescription}
          title={tag.used ? 'Used tags cannot be renamed or deleted.' : undefined}
          disabled={tag.used}
          onClick={() => onRename(tag)}
        >
          Rename
        </Button>
        {tag.archivedAt === null ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Archive ${tag.name}`}
            onClick={() => onArchive(tag)}
          >
            Archive
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Unarchive ${tag.name}`}
            onClick={() => onUnarchive(tag)}
          >
            Unarchive
          </Button>
        )}
        <Button
          variant="danger"
          size="sm"
          aria-label={`Delete ${tag.name}`}
          aria-describedby={usedDescription}
          title={tag.used ? 'Used tags cannot be renamed or deleted.' : undefined}
          disabled={tag.used}
          onClick={() => onDelete(tag)}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}

function TagSection({
  id,
  title,
  description,
  tags,
  onRename,
  onArchive,
  onUnarchive,
  onDelete,
}: TagActionHandlers & {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly tags: readonly Tag[];
}) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2
        id={id}
        className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100"
      >
        {title}
      </h2>
      {description !== undefined ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">{description}</p>
      ) : null}
      <ul className="space-y-3">
        {tags.map((tag) => (
          <li
            key={tag.id}
            className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <TagRow
              tag={tag}
              onRename={onRename}
              onArchive={onArchive}
              onUnarchive={onUnarchive}
              onDelete={onDelete}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function TagsScreen() {
  const queryClient = useQueryClient();
  const query = useTags();
  const [dialog, setDialog] = useState<TagDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const tags = query.data?.items ?? [];
  const activeTags = tags.filter((tag) => tag.archivedAt === null);
  const archivedTags = tags.filter((tag) => tag.archivedAt !== null);

  const closeDialog = (): void => setDialog(null);
  const openDialog = (next: TagDialog): void => {
    setNotice(null);
    setDialog(next);
  };
  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY });
  };

  const handleCreate = async (values: TagFormValues): Promise<void> => {
    await createTag(values);
    await refresh();
    setNotice('Tag created.');
  };

  const handleRename = async (id: string, values: TagFormValues): Promise<void> => {
    await renameTag(id, values);
    await refresh();
    setNotice('Tag renamed.');
  };

  const handleArchive = async (tag: Tag): Promise<void> => {
    await archiveTag(tag.id);
    await refresh();
    setNotice('Tag archived.');
  };

  const handleUnarchive = async (tag: Tag): Promise<void> => {
    await unarchiveTag(tag.id);
    await refresh();
    setNotice('Tag unarchived.');
  };

  const handleDelete = async (tag: Tag): Promise<void> => {
    await deleteTag(tag.id);
    await refresh();
    setNotice('Tag deleted.');
  };

  const handlers: TagActionHandlers = {
    onRename: (tag) => openDialog({ mode: 'rename', tag }),
    onArchive: (tag) => openDialog({ mode: 'archive', tag }),
    onUnarchive: (tag) => openDialog({ mode: 'unarchive', tag }),
    onDelete: (tag) => openDialog({ mode: 'delete', tag }),
  };

  return (
    <section aria-labelledby="tags-heading" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1
            id="tags-heading"
            className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            Tags
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Tags label entries so you can filter history. Tags in use can be archived but not
            renamed or deleted.
          </p>
        </div>
        <Button onClick={() => openDialog({ mode: 'create' })}>New tag</Button>
      </div>

      <p className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100">
        {FREE_TEXT_CUE}
      </p>

      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {query.isPending ? (
        <LoadingState label="Loading tags…" />
      ) : query.isError ? (
        <ErrorState
          title="Could not load tags"
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : tags.length === 0 ? (
        <EmptyState
          title="No tags yet"
          description="Create a tag to label entries and filter history."
        />
      ) : (
        <div className="space-y-6">
          <TagSection
            id="active-tags-heading"
            title="Active tags"
            tags={activeTags}
            {...handlers}
          />
          {archivedTags.length > 0 ? (
            <TagSection
              id="archived-tags-heading"
              title="Archived tags"
              description="Archived tags can't be attached to new entries or edits. Existing transactions keep them."
              tags={archivedTags}
              {...handlers}
            />
          ) : null}
        </div>
      )}

      {dialog?.mode === 'create' ? (
        <TagFormDialog mode="create" onSubmit={handleCreate} onClose={closeDialog} />
      ) : null}

      {dialog?.mode === 'rename' ? (
        <TagFormDialog
          mode="rename"
          tag={dialog.tag}
          onSubmit={(values) => handleRename(dialog.tag.id, values)}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'archive' ? (
        <TagConfirmDialog
          title={`Archive ${dialog.tag.name}?`}
          description="Archived tags can't be attached to new entries or edits. Existing transactions keep the tag, and you can unarchive it later."
          confirmLabel="Archive tag"
          pendingLabel="Archiving…"
          variant="primary"
          action="archive"
          onConfirm={() => handleArchive(dialog.tag)}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'unarchive' ? (
        <TagConfirmDialog
          title={`Unarchive ${dialog.tag.name}?`}
          description="The tag can be attached to entries again."
          confirmLabel="Unarchive tag"
          pendingLabel="Unarchiving…"
          variant="primary"
          action="unarchive"
          onConfirm={() => handleUnarchive(dialog.tag)}
          onClose={closeDialog}
        />
      ) : null}

      {dialog?.mode === 'delete' ? (
        <TagConfirmDialog
          title={`Delete ${dialog.tag.name}?`}
          description="Only tags that are not used on any transaction can be deleted. This can't be undone."
          confirmLabel="Delete tag"
          pendingLabel="Deleting…"
          variant="danger"
          action="delete"
          onConfirm={() => handleDelete(dialog.tag)}
          onClose={closeDialog}
        />
      ) : null}
    </section>
  );
}
