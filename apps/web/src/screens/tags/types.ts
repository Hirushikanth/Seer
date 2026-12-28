// Tag DTOs and request shapes mirrored from apps/api/src/ledger/tags/tag.types.ts and
// docs/planning/07-API-Contract.md sections 7 "Tags" and 8 DTOs.

export interface Tag {
  readonly id: string;
  readonly name: string;
  readonly archivedAt: string | null;
  readonly used: boolean;
}

export interface TagList {
  readonly items: readonly Tag[];
}

export interface TagWriteInput {
  readonly name: string;
}
