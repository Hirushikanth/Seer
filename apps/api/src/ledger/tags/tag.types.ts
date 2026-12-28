// Tag DTOs and row shapes (docs/planning/07-API-Contract.md sections 7 and 8 DTOs).

export interface TagDto {
  readonly id: string;
  readonly name: string;
  readonly archivedAt: string | null;
  readonly used: boolean;
}

export interface TagListDto {
  readonly items: readonly TagDto[];
}

export interface TagActor {
  readonly userId: string;
  readonly requestId: string;
}

export interface TagRow {
  readonly id: string;
  readonly name: string;
  readonly archived_at: Date | null;
}

export interface TagWithUsedRow extends TagRow {
  readonly used: boolean;
}
