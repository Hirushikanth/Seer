// Draft DTOs and service inputs (docs/planning/07-API-Contract.md sections 7 Drafts and 8
// DraftInput/Draft/DraftList). Response types are aliases so they are assignable to the
// canonical JSON object accepted by recordIdempotencySuccess.

export type DraftInput = Record<string, unknown>;

export type Draft = {
  id: string;
  data: DraftInput;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
};

export type DraftList = {
  items: Draft[];
  nextCursor: string | null;
};

export type DraftActor = {
  userId: string;
  requestId: string;
  addressHash: Buffer;
};

export type DraftRow = {
  id: string;
  payload: DraftInput;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
  cursor_ts: string;
};
