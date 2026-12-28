// CSV export serialization for POST /profile/export format=csv
// (docs/planning/07-API-Contract.md section 7 "Settings, export and deletion"; M5 checklist:
// "CSV export: UTF-8, neutralise cells beginning with =, +, -, @, tab or carriage return").
//
// Formula-injection neutralization ruling:
// - Free-text columns (names, descriptions, payees, notes, tag/category labels, draft data,
//   settings values, rate source labels) are always neutralized: a cell whose string value
//   begins with '=', '+', '-', '@', tab (\t) or carriage return (\r) is prefixed with a single
//   quote (').
// - Typed/server-generated columns (UUIDs, dates, timestamps, enum codes, booleans, integers and
//   money/rate decimal strings) are never neutralized: they are not user-authored text and
//   rewriting them would corrupt the data. In particular a negative money string such as
//   "-12.00" stays exactly "-12.00" (it would become "'-12.00" if it were a free-text cell).
// - Every file is UTF-8, starts with a header row of column names and uses CRLF record
//   separators. Fields containing a comma, double quote, CR or LF are wrapped in double quotes
//   with embedded quotes doubled (RFC 4180). Missing values are empty cells. Money values stay
//   exact decimal strings from PostgreSQL numeric::text and are never parsed as JS numbers.

import type {
  ExportAccount,
  ExportBudget,
  ExportCategory,
  ExportCsvFile,
  ExportDataset,
  ExportDraft,
  ExportPosting,
  ExportRate,
  ExportTag,
  ExportTransaction,
} from './export.types.js';

export type CsvCellKind = 'text' | 'typed';

export interface CsvColumn<Row> {
  readonly key: string;
  readonly kind: CsvCellKind;
  readonly value: (row: Row) => string;
}

export const DANGEROUS_PREFIXES: readonly string[] = ['=', '+', '-', '@', '\t', '\r'];

export function startsWithDangerousPrefix(value: string): boolean {
  return DANGEROUS_PREFIXES.some((prefix) => value.startsWith(prefix));
}

// Prefixes a dangerous-leading cell with a single quote; safe values are returned unchanged.
export function neutralizeFormula(value: string): string {
  return startsWithDangerousPrefix(value) ? `'${value}` : value;
}

function quoteCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function serializeCsv<Row>(
  columns: readonly CsvColumn<Row>[],
  rows: readonly Row[],
): string {
  const lines: string[] = [columns.map((column) => quoteCsvField(column.key)).join(',')];
  for (const row of rows) {
    const cells = columns.map((column) => {
      const raw = column.value(row);
      const safe = column.kind === 'text' ? neutralizeFormula(raw) : raw;
      return quoteCsvField(safe);
    });
    lines.push(cells.join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

const SETTINGS_FIELDS: readonly string[] = [
  'id',
  'username',
  'reportingCurrency',
  'timeZone',
  'preferences',
  'adultAttestedAt',
  'termsVersion',
  'privacyNoticeVersion',
  'createdAt',
  'deletionRequestedAt',
  'deletionEffectiveAt',
];

interface SettingsRow {
  readonly field: string;
  readonly value: string;
}

const SETTINGS_COLUMNS: readonly CsvColumn<SettingsRow>[] = [
  { key: 'field', kind: 'typed', value: (row) => row.field },
  { key: 'value', kind: 'text', value: (row) => row.value },
];

function buildSettingsRows(dataset: ExportDataset): SettingsRow[] {
  const user = dataset.user;
  const values: Record<string, string> = {
    id: user.id,
    username: user.username,
    reportingCurrency: user.reportingCurrency,
    timeZone: user.timeZone,
    preferences: JSON.stringify(user.preferences),
    adultAttestedAt: user.adultAttestedAt,
    termsVersion: user.termsVersion,
    privacyNoticeVersion: user.privacyNoticeVersion,
    createdAt: user.createdAt,
    deletionRequestedAt: user.deletionRequestedAt ?? '',
    deletionEffectiveAt: user.deletionEffectiveAt ?? '',
  };
  return SETTINGS_FIELDS.map((field) => ({ field, value: values[field] ?? '' }));
}

const ACCOUNT_COLUMNS: readonly CsvColumn<ExportAccount>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'name', kind: 'text', value: (row) => row.name },
  { key: 'type', kind: 'typed', value: (row) => row.type },
  { key: 'currency', kind: 'typed', value: (row) => row.currency },
  { key: 'status', kind: 'typed', value: (row) => row.status },
  { key: 'description', kind: 'text', value: (row) => row.description ?? '' },
  { key: 'withdrawalFee', kind: 'typed', value: (row) => row.withdrawalFee ?? '' },
  { key: 'creditLimit', kind: 'typed', value: (row) => row.creditLimit ?? '' },
  {
    key: 'dueDay',
    kind: 'typed',
    value: (row) => (row.dueDay === null ? '' : String(row.dueDay)),
  },
  {
    key: 'openingBalanceTransactionId',
    kind: 'typed',
    value: (row) => row.openingBalance?.transactionId ?? '',
  },
  {
    key: 'openingBalanceDate',
    kind: 'typed',
    value: (row) => row.openingBalance?.date ?? '',
  },
  {
    key: 'openingBalanceAmount',
    kind: 'typed',
    value: (row) => row.openingBalance?.amount ?? '',
  },
];

const CATEGORY_COLUMNS: readonly CsvColumn<ExportCategory>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'name', kind: 'text', value: (row) => row.name },
  { key: 'kind', kind: 'typed', value: (row) => row.kind },
  { key: 'parentId', kind: 'typed', value: (row) => row.parentId ?? '' },
  { key: 'archivedAt', kind: 'typed', value: (row) => row.archivedAt ?? '' },
  { key: 'systemKey', kind: 'text', value: (row) => row.systemKey ?? '' },
  { key: 'builtIn', kind: 'typed', value: (row) => (row.builtIn ? 'true' : 'false') },
];

const TAG_COLUMNS: readonly CsvColumn<ExportTag>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'name', kind: 'text', value: (row) => row.name },
  { key: 'archivedAt', kind: 'typed', value: (row) => row.archivedAt ?? '' },
  { key: 'used', kind: 'typed', value: (row) => (row.used ? 'true' : 'false') },
];

const DRAFT_COLUMNS: readonly CsvColumn<ExportDraft>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'data', kind: 'text', value: (row) => JSON.stringify(row.data) },
  { key: 'createdAt', kind: 'typed', value: (row) => row.createdAt },
  { key: 'updatedAt', kind: 'typed', value: (row) => row.updatedAt },
  { key: 'expiresAt', kind: 'typed', value: (row) => row.expiresAt },
];

const TRANSACTION_COLUMNS: readonly CsvColumn<ExportTransaction>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'type', kind: 'typed', value: (row) => row.type },
  { key: 'effectiveDate', kind: 'typed', value: (row) => row.effectiveDate },
  { key: 'postedAt', kind: 'typed', value: (row) => row.postedAt },
  { key: 'payee', kind: 'text', value: (row) => row.payee ?? '' },
  { key: 'notes', kind: 'text', value: (row) => row.notes ?? '' },
  { key: 'fxRate', kind: 'typed', value: (row) => row.fx?.rate ?? '' },
  { key: 'fxRateDate', kind: 'typed', value: (row) => row.fx?.rateDate ?? '' },
  { key: 'fxSource', kind: 'text', value: (row) => row.fx?.source ?? '' },
  { key: 'originalTransactionId', kind: 'typed', value: (row) => row.originalTransactionId ?? '' },
  { key: 'reversedById', kind: 'typed', value: (row) => row.reversedById ?? '' },
  { key: 'correctionId', kind: 'typed', value: (row) => row.correction?.id ?? '' },
  { key: 'correctionRole', kind: 'typed', value: (row) => row.correction?.role ?? '' },
  { key: 'tagIds', kind: 'typed', value: (row) => row.tagIds.join(';') },
];

interface PostingRow {
  readonly transactionId: string;
  readonly posting: ExportPosting;
}

const POSTING_COLUMNS: readonly CsvColumn<PostingRow>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.posting.id },
  { key: 'transactionId', kind: 'typed', value: (row) => row.transactionId },
  { key: 'ledgerAccountId', kind: 'typed', value: (row) => row.posting.ledgerAccountId },
  { key: 'accountId', kind: 'typed', value: (row) => row.posting.accountId ?? '' },
  { key: 'categoryId', kind: 'typed', value: (row) => row.posting.categoryId ?? '' },
  { key: 'systemCode', kind: 'typed', value: (row) => row.posting.systemCode ?? '' },
  { key: 'amount', kind: 'typed', value: (row) => row.posting.amount },
  { key: 'currency', kind: 'typed', value: (row) => row.posting.currency },
];

const BUDGET_COLUMNS: readonly CsvColumn<ExportBudget>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'month', kind: 'typed', value: (row) => row.month },
  { key: 'categoryId', kind: 'typed', value: (row) => row.categoryId ?? '' },
  { key: 'limit', kind: 'typed', value: (row) => row.limit },
  { key: 'currency', kind: 'typed', value: (row) => row.currency },
];

const RATE_COLUMNS: readonly CsvColumn<ExportRate>[] = [
  { key: 'id', kind: 'typed', value: (row) => row.id },
  { key: 'base', kind: 'typed', value: (row) => row.base },
  { key: 'quote', kind: 'typed', value: (row) => row.quote },
  { key: 'date', kind: 'typed', value: (row) => row.date },
  { key: 'rate', kind: 'typed', value: (row) => row.rate },
  { key: 'source', kind: 'text', value: (row) => row.source },
  { key: 'fetchedAt', kind: 'typed', value: (row) => row.fetchedAt },
];

// Fixed CSV file set and order inside the ZIP archive.
export const EXPORT_CSV_FILE_NAMES = [
  'accounts.csv',
  'categories.csv',
  'tags.csv',
  'drafts.csv',
  'transactions.csv',
  'postings.csv',
  'budgets.csv',
  'manual-rates.csv',
  'rates-used.csv',
  'settings.csv',
] as const;

export function buildExportCsvFiles(dataset: ExportDataset): ExportCsvFile[] {
  const postingRows: PostingRow[] = [];
  for (const transaction of dataset.transactions) {
    for (const posting of transaction.postings) {
      postingRows.push({ transactionId: transaction.id, posting });
    }
  }
  return [
    { name: 'accounts.csv', content: serializeCsv(ACCOUNT_COLUMNS, dataset.accounts) },
    { name: 'categories.csv', content: serializeCsv(CATEGORY_COLUMNS, dataset.categories) },
    { name: 'tags.csv', content: serializeCsv(TAG_COLUMNS, dataset.tags) },
    { name: 'drafts.csv', content: serializeCsv(DRAFT_COLUMNS, dataset.drafts) },
    { name: 'transactions.csv', content: serializeCsv(TRANSACTION_COLUMNS, dataset.transactions) },
    { name: 'postings.csv', content: serializeCsv(POSTING_COLUMNS, postingRows) },
    { name: 'budgets.csv', content: serializeCsv(BUDGET_COLUMNS, dataset.budgets) },
    { name: 'manual-rates.csv', content: serializeCsv(RATE_COLUMNS, dataset.manualRates) },
    { name: 'rates-used.csv', content: serializeCsv(RATE_COLUMNS, dataset.ratesUsed) },
    { name: 'settings.csv', content: serializeCsv(SETTINGS_COLUMNS, buildSettingsRows(dataset)) },
  ];
}
