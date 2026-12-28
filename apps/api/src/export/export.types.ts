// Data-export types for POST /profile/export (docs/planning/07-API-Contract.md sections 7
// "Settings, export and deletion" and 8 ExportRequest).
//
// The export document contains only user-owned profile/settings and ledger data plus the fetched
// exchange-rate rows visible to the user that its data may depend on. Credential material
// (password hashes, session/CSRF token hashes, recovery-code hashes, trusted-device hashes or
// any other identity secret) is never selected by the export queries.

export type ExportFormat = 'json' | 'csv';

export const EXPORT_FORMATS: readonly ExportFormat[] = ['json', 'csv'];

export interface ExportUser {
  id: string;
  username: string;
  reportingCurrency: string;
  timeZone: string;
  preferences: Record<string, unknown>;
  adultAttestedAt: string;
  termsVersion: string;
  privacyNoticeVersion: string;
  createdAt: string;
  deletionRequestedAt: string | null;
  deletionEffectiveAt: string | null;
}

export interface ExportOpeningBalance {
  transactionId: string;
  date: string;
  // Signed account-ledger posting amount of the live (unreversed) opening-balance transaction.
  amount: string;
}

export interface ExportAccount {
  id: string;
  name: string;
  type: string;
  currency: string;
  status: string;
  description: string | null;
  withdrawalFee: string | null;
  creditLimit: string | null;
  dueDay: number | null;
  openingBalance: ExportOpeningBalance | null;
}

export interface ExportCategory {
  id: string;
  name: string;
  kind: string;
  parentId: string | null;
  archivedAt: string | null;
  systemKey: string | null;
  builtIn: boolean;
}

export interface ExportTag {
  id: string;
  name: string;
  archivedAt: string | null;
  used: boolean;
}

export interface ExportDraft {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface ExportPosting {
  id: string;
  ledgerAccountId: string;
  amount: string;
  currency: string;
  accountId: string | null;
  categoryId: string | null;
  systemCode: string | null;
}

export interface ExportFx {
  rate: string;
  rateDate: string;
  source: string;
}

export interface ExportCorrectionRef {
  id: string;
  role: string;
}

export interface ExportTransaction {
  id: string;
  type: string;
  effectiveDate: string;
  postedAt: string;
  payee: string | null;
  notes: string | null;
  fx: ExportFx | null;
  originalTransactionId: string | null;
  reversedById: string | null;
  correction: ExportCorrectionRef | null;
  tagIds: string[];
  postings: ExportPosting[];
}

export interface ExportBudget {
  id: string;
  month: string;
  categoryId: string | null;
  limit: string;
  currency: string;
}

export interface ExportRate {
  id: string;
  base: string;
  quote: string;
  date: string;
  rate: string;
  source: string;
  fetchedAt: string;
}

export interface ExportDataset {
  generatedAt: string;
  user: ExportUser;
  accounts: ExportAccount[];
  categories: ExportCategory[];
  tags: ExportTag[];
  drafts: ExportDraft[];
  transactions: ExportTransaction[];
  budgets: ExportBudget[];
  manualRates: ExportRate[];
  ratesUsed: ExportRate[];
}

export interface ExportJsonDocument {
  exportVersion: 1;
  generatedAt: string;
  user: ExportUser;
  accounts: ExportAccount[];
  categories: ExportCategory[];
  tags: ExportTag[];
  drafts: ExportDraft[];
  transactions: ExportTransaction[];
  budgets: ExportBudget[];
  manualRates: ExportRate[];
  ratesUsed: ExportRate[];
}

export interface ExportCsvFile {
  readonly name: string;
  readonly content: string;
}

export interface ExportFile {
  readonly filename: string;
  readonly contentType: string;
  readonly body: Buffer;
}
