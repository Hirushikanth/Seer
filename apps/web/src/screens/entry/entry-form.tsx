// Entry form used by the New entry screen (create + correction) and by the Drafts screen
// (edit saved draft). Handles INCOME, EXPENSE (with split categories), same- and cross-currency
// TRANSFER, linked and unlinked REFUND, and CORRECTION replacement payloads.
import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { DateInput } from '../../components/DateInput';
import { Dialog } from '../../components/Dialog';
import { FieldError } from '../../components/FieldError';
import { MoneyInput } from '../../components/MoneyInput';
import { Link } from '../../components/Router';
import { Select, type SelectOption } from '../../components/Select';
import { EmptyState, ErrorState, LoadingState } from '../../components/States';
import { TextField } from '../../components/TextField';
import {
  HINT_CLASSES,
  INPUT_CLASSES,
  LABEL_CLASSES,
  cx,
} from '../../components/field-utils';
import { apiGet, apiPostIdempotent, apiPutIdempotent, isApiError } from '../../lib/api-client';
import { formatDate, formatMoney, todayIsoDate } from '../../lib/format';
import { decimalPlacesFor, useCurrencies } from '../../lib/meta';
import { useSession } from '../../lib/session-context';
import type {
  AccountDto,
  AccountList,
  CategoryDto,
  CategoryList,
  CorrectionResultDto,
  DraftDto,
  EntryInput,
  EntryType,
  RefundMode,
  TagDto,
  TagList,
  TransactionDto,
  TransactionListDto,
} from '../../lib/ledger-types';
import { compareDecimals, deriveRate, isDecimalString, subtractDecimals, sumDecimals } from './decimal';
import {
  ENTRY_TYPE_LABELS,
  MAX_TAGS_PER_ENTRY,
  NOTES_MAX_LENGTH,
  PAYEE_MAX_LENGTH,
  WARNING_MESSAGES,
} from './entry-constants';
import { presentError } from './error-copy';
import {
  createCategoryLine,
  createDefaultValues,
  draftInputFromValues,
  entryInputFromValues,
  formatExpiryDate,
  nextCategoryLineKey,
  purchaseAmount,
  purchaseCaps,
  purchaseCategoryAmounts,
  purchaseCurrency,
  type CategoryLineValue,
  type FormValues,
} from './form-values';
import { claimSubmissionKey, submissionSignature, type SubmissionKey } from './idempotency';
import {
  minDateFor,
  validateDraftValues,
  validatePostValues,
  type FieldErrors,
  type PurchaseValidationInfo,
} from './validation';

export interface EntryFormProps {
  readonly mode: 'create' | 'correct' | 'draft-edit';
  readonly initialType?: EntryType | undefined;
  readonly initialRefundMode?: RefundMode | undefined;
  readonly initialOriginalId?: string | undefined;
  readonly initialValues?: FormValues | undefined;
  readonly lockedType?: EntryType | undefined;
  readonly correctionId?: string | undefined;
  readonly draftId?: string | undefined;
  readonly excludeRefundId?: string | undefined;
  readonly onDraftSaved?: ((draft: DraftDto) => void) | undefined;
  readonly onCancelDraftEdit?: (() => void) | undefined;
}

type SubmittedAction = 'post' | 'draft' | 'correct' | 'draft-edit';

type SuccessState =
  | { readonly kind: 'posted'; readonly txn: TransactionDto; readonly replayed: boolean }
  | { readonly kind: 'draft'; readonly draft: DraftDto; readonly replayed: boolean }
  | { readonly kind: 'corrected'; readonly result: CorrectionResultDto; readonly replayed: boolean };

const ENTRY_TYPES: readonly EntryType[] = ['INCOME', 'EXPENSE', 'TRANSFER', 'REFUND'];

const SAFETY_CUE =
  "Don't put passwords, recovery codes, card PINs, full card numbers, or private documents in payee, notes or tags — Seer stores them as plain text.";

// Advisory remaining-refundable caps need the purchase's unreversed linked refunds. The
// history endpoint caps limit at 100, so walk the cursor (bounded to 5 pages = 500 refunds)
// rather than silently undercounting. The API recomputes the exact cap when posting.
const REFUND_PAGES_FOR_CAPS = 5;
const REFUNDS_PAGE_SIZE = 100;

async function fetchRefundsForCaps(): Promise<readonly TransactionDto[]> {
  const collected: TransactionDto[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < REFUND_PAGES_FOR_CAPS; page += 1) {
    const result: TransactionListDto = await apiGet<TransactionListDto>('/transactions', {
      query: {
        type: 'REFUND',
        limit: REFUNDS_PAGE_SIZE,
        ...(cursor === null ? {} : { cursor }),
      },
    });
    collected.push(...result.items);
    if (result.nextCursor === null || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return collected;
}

function accountLabel(account: AccountDto): string {
  return `${account.name} (${account.currency})${
    account.status === 'ARCHIVED' ? ' (archived)' : ''
  }`;
}

function categoryLabel(category: CategoryDto): string {
  return category.archivedAt !== null ? `${category.name} (archived)` : category.name;
}

function activeAccountOptions(accounts: readonly AccountDto[]): SelectOption[] {
  return accounts
    .filter((account) => account.status === 'ACTIVE')
    .map((account) => ({ value: account.id, label: accountLabel(account) }));
}

function withCurrentAccount(
  options: readonly SelectOption[],
  accountsById: ReadonlyMap<string, AccountDto>,
  currentId: string,
): SelectOption[] {
  if (currentId === '' || options.some((option) => option.value === currentId)) {
    return [...options];
  }
  const account = accountsById.get(currentId);
  return [
    ...options,
    {
      value: currentId,
      label:
        account === undefined ? `${currentId} (unavailable)` : `${accountLabel(account)} (unavailable)`,
    },
  ];
}

function categoryOptionsForKind(
  categories: readonly CategoryDto[],
  kind: 'INCOME' | 'EXPENSE',
): SelectOption[] {
  return categories
    .filter((category) => category.archivedAt === null && category.kind === kind)
    .map((category) => ({ value: category.id, label: categoryLabel(category) }));
}

function withCurrentCategory(
  options: readonly SelectOption[],
  categoriesById: ReadonlyMap<string, CategoryDto>,
  currentId: string,
  suffix = '',
): SelectOption[] {
  if (currentId === '' || options.some((option) => option.value === currentId)) {
    return [...options];
  }
  const category = categoriesById.get(currentId);
  return [
    ...options,
    {
      value: currentId,
      label:
        category === undefined
          ? `${currentId} (unavailable)`
          : `${categoryLabel(category)}${suffix}`,
    },
  ];
}

function tagsForSelection(
  allTags: readonly TagDto[],
  selectedIds: readonly string[],
): readonly TagDto[] {
  const active = allTags.filter((tag) => tag.archivedAt === null);
  const activeIds = new Set(active.map((tag) => tag.id));
  const selectedArchived = selectedIds
    .filter((id) => !activeIds.has(id))
    .map((id) => allTags.find((tag) => tag.id === id))
    .filter((tag): tag is TagDto => tag !== undefined);
  return [...active, ...selectedArchived];
}

export function EntryForm(props: EntryFormProps) {
  const {
    mode,
    initialType,
    initialRefundMode,
    initialOriginalId,
    initialValues,
    lockedType,
    correctionId,
    draftId,
    excludeRefundId,
    onDraftSaved,
    onCancelDraftEdit,
  } = props;

  const session = useSession();
  const user = session.user;
  const timeZone = user?.timeZone ?? 'UTC';
  const dateFormat = user?.preferences.dateFormat ?? 'YYYY-MM-DD';
  const numberFormat = user?.preferences.numberFormat ?? '1,234.56';
  const today = todayIsoDate(timeZone);
  const reactId = useId();
  const uid = reactId.replace(/[^A-Za-z0-9_-]/g, '');
  const notesId = `entry-notes-${uid}`;
  const notesHintId = `${notesId}-hint`;
  const notesErrorId = `${notesId}-error`;

  const [values, setValues] = useState<FormValues>(() =>
    initialValues !== undefined
      ? initialValues
      : createDefaultValues({
          type: initialType ?? lockedType ?? 'EXPENSE',
          refundMode: initialRefundMode ?? 'UNLINKED',
          date: today,
          originalTransactionId: initialOriginalId,
        }),
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState<SubmittedAction | null>(null);
  const [success, setSuccess] = useState<SuccessState | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const submissionRef = useRef<SubmissionKey | null>(null);

  const accountsQuery = useQuery({
    queryKey: ['entry', 'accounts'],
    queryFn: () => apiGet<AccountList>('/accounts'),
  });
  const categoriesQuery = useQuery({
    queryKey: ['entry', 'categories'],
    queryFn: () => apiGet<CategoryList>('/categories', { query: { includeArchived: true } }),
  });
  const tagsQuery = useQuery({
    queryKey: ['entry', 'tags'],
    queryFn: () => apiGet<TagList>('/tags', { query: { includeArchived: true } }),
  });
  const currenciesQuery = useCurrencies();

  const accounts = useMemo(() => accountsQuery.data?.items ?? [], [accountsQuery.data]);
  const categories = useMemo(() => categoriesQuery.data?.items ?? [], [categoriesQuery.data]);
  const tags = useMemo(() => tagsQuery.data?.items ?? [], [tagsQuery.data]);
  const currencyItems = useMemo(() => currenciesQuery.data?.items ?? [], [currenciesQuery.data]);

  const accountsById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  );
  const categoriesById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  const decimalPlacesForCurrency = useCallback(
    (currency: string) => decimalPlacesFor(currency, currencyItems) ?? 2,
    [currencyItems],
  );

  const linkedOriginalId =
    values.type === 'REFUND' && values.refundMode === 'LINKED' ? values.originalTransactionId : '';

  const originalQuery = useQuery({
    queryKey: ['entry', 'transaction', linkedOriginalId],
    queryFn: () => apiGet<TransactionDto>(`/transactions/${linkedOriginalId}`),
    enabled: linkedOriginalId !== '',
  });
  const originalData = originalQuery.data;

  const refundsQuery = useQuery({
    queryKey: ['entry', 'refunds-for-caps', originalData?.id ?? 'none'],
    queryFn: fetchRefundsForCaps,
    enabled:
      originalData !== undefined &&
      values.type === 'REFUND' &&
      values.refundMode === 'LINKED',
  });

  const purchasesQuery = useQuery({
    queryKey: ['entry', 'purchase-picker'],
    queryFn: () =>
      apiGet<TransactionListDto>('/transactions', { query: { type: 'EXPENSE', limit: 20 } }),
    enabled: pickerOpen,
  });

  const purchaseInfo: PurchaseValidationInfo | null = useMemo(() => {
    if (originalData === undefined) return null;
    const refusal =
      originalData.type !== 'EXPENSE'
        ? 'This transaction is not an expense and cannot be refunded.'
        : originalData.reversedById !== null
          ? 'This purchase has already been reversed, so it cannot be refunded.'
          : null;
    const amounts =
      originalData.type === 'EXPENSE'
        ? purchaseCategoryAmounts(originalData)
        : new Map<string, string>();
    const caps = purchaseCaps(originalData, refundsQuery.data ?? [], excludeRefundId);
    const remainingByCategory = new Map<string, string>();
    for (const categoryId of amounts.keys()) {
      const cap = caps.get(categoryId);
      if (cap !== undefined) remainingByCategory.set(categoryId, cap.remaining);
    }
    return {
      date: originalData.date,
      currency: purchaseCurrency(originalData),
      categoryIds: new Set(amounts.keys()),
      remainingByCategory,
      refusal,
    };
  }, [originalData, refundsQuery.data, excludeRefundId]);

  const sourceAccount = accountsById.get(values.sourceAccountId);
  const destinationAccount = accountsById.get(values.destinationAccountId);
  const crossCurrency =
    values.type === 'TRANSFER' &&
    sourceAccount !== undefined &&
    destinationAccount !== undefined &&
    sourceAccount.currency !== destinationAccount.currency;

  // Same-currency bank -> cash transfers default the fee to the source bank's withdrawal fee
  // while the field is untouched; cross-currency transfers default it to "0". Typing in the
  // field (including an explicit "0") marks it touched and stops the derived default.
  const defaultFee = crossCurrency
    ? '0'
    : sourceAccount?.type === 'BANK' && destinationAccount?.type === 'CASH'
      ? (sourceAccount.withdrawalFee ?? '0')
      : '';
  const effectiveFee = values.feeTouched ? values.fee : defaultFee;
  const effectiveValues: FormValues =
    effectiveFee === values.fee ? values : { ...values, fee: effectiveFee };

  const minDate = minDateFor(values, purchaseInfo?.date ?? null);
  const purchaseReversed = originalData !== undefined && originalData.reversedById !== null;

  const liveCheck = useMemo(() => {
    if (values.type === 'TRANSFER') return null;
    const nonEmpty = values.categoryLines.filter(
      (line) => line.categoryId !== '' || line.amount !== '',
    );
    if (nonEmpty.length === 0 || values.amount === '') return null;
    const amountsValid = nonEmpty.every(
      (line) => isDecimalString(line.amount) && compareDecimals(line.amount, '0') > 0,
    );
    if (!amountsValid) return null;
    if (!isDecimalString(values.amount) || compareDecimals(values.amount, '0') <= 0) return null;
    const sum = sumDecimals(nonEmpty.map((line) => line.amount));
    const matches = compareDecimals(sum, values.amount) === 0;
    const difference = matches ? '0' : subtractDecimals(sum, values.amount);
    return { sum, matches, difference };
  }, [values.type, values.categoryLines, values.amount]);

  if (
    accountsQuery.isPending ||
    categoriesQuery.isPending ||
    tagsQuery.isPending ||
    currenciesQuery.isPending
  ) {
    return <LoadingState label="Loading entry options…" />;
  }

  const loadError =
    accountsQuery.error ?? categoriesQuery.error ?? tagsQuery.error ?? currenciesQuery.error;
  if (
    accountsQuery.isError ||
    categoriesQuery.isError ||
    tagsQuery.isError ||
    currenciesQuery.isError
  ) {
    return (
      <ErrorState
        error={loadError}
        title="Could not load entry options"
        onRetry={() => {
          if (accountsQuery.isError) void accountsQuery.refetch();
          if (categoriesQuery.isError) void categoriesQuery.refetch();
          if (tagsQuery.isError) void tagsQuery.refetch();
          if (currenciesQuery.isError) void currenciesQuery.refetch();
        }}
      />
    );
  }

  // --- state helpers -----------------------------------------------------------------------

  function clearFieldErrors(...keys: string[]): void {
    setFieldErrors((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const key of keys) {
        if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }

  function updateValue(patch: Partial<FormValues>): void {
    setValues((previous) => ({ ...previous, ...patch }));
  }

  function resetSuccessAndError(): void {
    setFormError(null);
    setFieldErrors({});
    setSuccess(null);
  }

  function mapServerFieldErrors(error: unknown): FieldErrors {
    if (!isApiError(error) || error.code !== 'VALIDATION_FAILED') return {};
    const mapped: FieldErrors = {};
    for (const field of error.fields) {
      const clean = field.path.startsWith('replacement.')
        ? field.path.slice('replacement.'.length)
        : field.path;
      let key = clean;
      if (clean === 'tagIds' || clean.startsWith('tagIds[')) key = 'tagIds';
      if (mapped[key] === undefined) mapped[key] = field.message;
    }
    return mapped;
  }

  function applyError(error: unknown): void {
    if (isApiError(error) && error.code === 'IDEMPOTENCY_KEY_REUSED') {
      submissionRef.current = null;
    }
    const mapped = mapServerFieldErrors(error);
    if (Object.keys(mapped).length > 0) {
      setFieldErrors(mapped);
    }
    setFormError(error);
  }

  // --- shared field handlers ---------------------------------------------------------------

  function handleTypeChange(nextType: EntryType): void {
    if (lockedType !== undefined || nextType === values.type) return;
    resetSuccessAndError();
    submissionRef.current = null;
    setValues((previous) => ({
      ...previous,
      type: nextType,
      refundMode: 'UNLINKED',
      accountId: '',
      amount: '',
      categoryLines: [createCategoryLine(nextCategoryLineKey())],
      sourceAccountId: '',
      destinationAccountId: '',
      amountSent: '',
      amountReceived: '',
      fee: '',
      feeTouched: false,
      originalTransactionId: '',
    }));
  }

  function handleRefundModeChange(nextMode: RefundMode): void {
    if (nextMode === values.refundMode) return;
    resetSuccessAndError();
    setValues((previous) => ({
      ...previous,
      refundMode: nextMode,
      originalTransactionId: '',
      accountId: '',
      amount: '',
      categoryLines: [createCategoryLine(nextCategoryLineKey())],
    }));
  }

  function handleSourceAccountChange(accountId: string): void {
    frameTransferChange(accountId, values.destinationAccountId, true);
  }

  function handleDestinationAccountChange(accountId: string): void {
    frameTransferChange(values.sourceAccountId, accountId, false);
  }

  function frameTransferChange(sourceId: string, destinationId: string, sourceChanged: boolean): void {
    const source = accountsById.get(sourceId);
    const destination = accountsById.get(destinationId);
    const nextCross =
      source !== undefined &&
      destination !== undefined &&
      source.currency !== destination.currency;
    setValues((previous) => {
      const next: FormValues = sourceChanged
        ? { ...previous, sourceAccountId: sourceId, feeTouched: false }
        : { ...previous, destinationAccountId: destinationId, feeTouched: false };
      if (nextCross) {
        const amountSent = previous.amountSent === '' ? previous.amount : previous.amountSent;
        return { ...next, amountSent, amount: '' };
      }
      const amount = previous.amount === '' ? previous.amountSent : previous.amount;
      return { ...next, amount, amountSent: '', amountReceived: '' };
    });
    clearFieldErrors('sourceAccountId', 'destinationAccountId', 'amount', 'amountSent', 'amountReceived');
  }

  function updateCategoryLine(
    key: string,
    index: number,
    patch: Partial<Pick<CategoryLineValue, 'categoryId' | 'amount'>>,
  ): void {
    setValues((previous) => ({
      ...previous,
      categoryLines: previous.categoryLines.map((line) =>
        line.key === key ? { ...line, ...patch } : line,
      ),
    }));
    clearFieldErrors(`categories[${index}].categoryId`, `categories[${index}].amount`, 'categories');
  }

  function addCategoryLine(): void {
    setValues((previous) => ({
      ...previous,
      categoryLines: [...previous.categoryLines, createCategoryLine(nextCategoryLineKey())],
    }));
  }

  function removeCategoryLine(index: number): void {
    setValues((previous) => {
      if (previous.categoryLines.length <= 1) return previous;
      return {
        ...previous,
        categoryLines: previous.categoryLines.filter((_, lineIndex) => lineIndex !== index),
      };
    });
    // Indices shift after a removal, so drop category-scoped errors.
    setFieldErrors((previous) => {
      const next: FieldErrors = {};
      for (const [key, message] of Object.entries(previous)) {
        if (!key.startsWith('categories')) next[key] = message;
      }
      return next;
    });
  }

  function toggleTag(tagId: string, checked: boolean): void {
    if (
      checked &&
      values.tagIds.length >= MAX_TAGS_PER_ENTRY &&
      !values.tagIds.includes(tagId)
    ) {
      setFieldErrors((previous) => ({
        ...previous,
        tagIds: `At most ${String(MAX_TAGS_PER_ENTRY)} tags are allowed.`,
      }));
      return;
    }
    setValues((previous) => ({
      ...previous,
      tagIds: checked
        ? previous.tagIds.includes(tagId)
          ? previous.tagIds
          : [...previous.tagIds, tagId]
        : previous.tagIds.filter((id) => id !== tagId),
    }));
    clearFieldErrors('tagIds');
  }

  function handleSelectPurchase(purchase: TransactionDto): void {
    setPickerOpen(false);
    setFormError(null);
    setFieldErrors({});
    const currentAccount = accountsById.get(values.accountId);
    const keepAccount =
      currentAccount !== undefined && currentAccount.currency === purchaseCurrency(purchase);
    setValues((previous) => ({
      ...previous,
      originalTransactionId: purchase.id,
      accountId: keepAccount ? previous.accountId : '',
      amount: '',
      categoryLines: [createCategoryLine(nextCategoryLineKey())],
      date:
        previous.date !== '' && previous.date < purchase.date ? purchase.date : previous.date,
    }));
  }

  // --- submissions -------------------------------------------------------------------------

  async function handlePost(): Promise<void> {
    resetSuccessAndError();
    const errors = validatePostValues(effectiveValues, {
      today,
      decimalPlacesFor: decimalPlacesForCurrency,
      accountsById,
      categoriesById,
      crossCurrency,
      purchase: purchaseInfo,
    });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload: EntryInput = entryInputFromValues(effectiveValues, { crossCurrency });
    const isCorrection = mode === 'correct';
    const path = isCorrection ? `/transactions/${correctionId ?? ''}/correct` : '/transactions';
    const body: unknown = isCorrection ? { replacement: payload } : payload;
    const signature = submissionSignature(isCorrection ? 'correct' : 'create', path, body);
    const claim = claimSubmissionKey(submissionRef.current, signature);
    submissionRef.current = claim.state;
    setSubmitting(isCorrection ? 'correct' : 'post');
    try {
      if (isCorrection) {
        const result = await apiPostIdempotent<CorrectionResultDto>(path, body, claim.options);
        submissionRef.current = null;
        setSuccess({ kind: 'corrected', result: result.data, replayed: result.replayed });
      } else {
        const result = await apiPostIdempotent<TransactionDto>(path, body, claim.options);
        submissionRef.current = null;
        setSuccess({ kind: 'posted', txn: result.data, replayed: result.replayed });
        setValues(createDefaultValues({ type: values.type, refundMode: 'UNLINKED', date: today }));
        setFieldErrors({});
      }
    } catch (error) {
      applyError(error);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleSaveDraft(): Promise<void> {
    resetSuccessAndError();
    const errors = validateDraftValues(effectiveValues);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload = draftInputFromValues(effectiveValues, { crossCurrency });
    const path = '/transaction-drafts';
    const signature = submissionSignature('draft-create', path, payload);
    const claim = claimSubmissionKey(submissionRef.current, signature);
    submissionRef.current = claim.state;
    setSubmitting('draft');
    try {
      const result = await apiPostIdempotent<DraftDto>(path, payload, claim.options);
      submissionRef.current = null;
      setSuccess({ kind: 'draft', draft: result.data, replayed: result.replayed });
      setValues(createDefaultValues({ type: values.type, refundMode: 'UNLINKED', date: today }));
      setFieldErrors({});
    } catch (error) {
      applyError(error);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleSaveDraftEdit(): Promise<void> {
    resetSuccessAndError();
    const errors = validateDraftValues(effectiveValues);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload = draftInputFromValues(effectiveValues, { crossCurrency });
    const path = `/transaction-drafts/${draftId ?? ''}`;
    const signature = submissionSignature('draft-replace', path, payload);
    const claim = claimSubmissionKey(submissionRef.current, signature);
    submissionRef.current = claim.state;
    setSubmitting('draft-edit');
    try {
      const result = await apiPutIdempotent<DraftDto>(path, payload, claim.options);
      submissionRef.current = null;
      onDraftSaved?.(result.data);
    } catch (error) {
      applyError(error);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting !== null) return;
    if (mode === 'draft-edit') {
      await handleSaveDraftEdit();
      return;
    }
    await handlePost();
  }

  // --- correction success panel --------------------------------------------------------------

  if (mode === 'correct' && success !== null && success.kind === 'corrected') {
    const result = success.result;
    const warnings = result.replacement.warnings;
    return (
      <div className="space-y-4">
        <Alert variant="success" title="Transaction corrected">
          <p>
            Correction ID: <span className="font-mono text-xs">{result.correctionId}</span>
          </p>
          <p>
            Reversal: <span className="font-mono text-xs">{result.reversal.id}</span>
          </p>
          <p>
            Replacement: <span className="font-mono text-xs">{result.replacement.id}</span>
          </p>
          {success.replayed ? (
            <p className="mt-1 text-xs opacity-80">
              This response was replayed from the earlier identical submission.
            </p>
          ) : null}
        </Alert>
        {warnings.length > 0 ? (
          <Alert variant="warning" title="Replacement posted with warnings">
            <ul className="list-disc space-y-1 pl-5">
              {warnings.map((warning) => (
                <li key={warning}>{WARNING_MESSAGES[warning]}</li>
              ))}
            </ul>
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <Link
            to="/entry"
            replace
            className="inline-flex items-center justify-center rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:bg-emerald-700 dark:hover:bg-emerald-600"
          >
            Start a new entry
          </Link>
          <Link
            to="/history"
            className="inline-flex items-center justify-center rounded-lg border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            View history
          </Link>
        </div>
      </div>
    );
  }

  // --- derived render data -------------------------------------------------------------------

  const requiredKind: 'INCOME' | 'EXPENSE' = values.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
  const accountSelectValue = values.accountId;
  const linked = values.type === 'REFUND' && values.refundMode === 'LINKED';
  const purchaseCurrencyCode = purchaseInfo?.currency ?? '';

  let accountOptions: SelectOption[];
  if (linked) {
    const activeInCurrency = accounts
      .filter(
        (account) =>
          account.status === 'ACTIVE' &&
          (purchaseCurrencyCode === '' || account.currency === purchaseCurrencyCode),
      )
      .map((account) => ({ value: account.id, label: accountLabel(account) }));
    accountOptions = withCurrentAccount(activeInCurrency, accountsById, accountSelectValue);
  } else {
    accountOptions = withCurrentAccount(
      activeAccountOptions(accounts),
      accountsById,
      accountSelectValue,
    );
  }

  const account = accountsById.get(accountSelectValue);
  const accountCurrency = linked && purchaseCurrencyCode !== ''
    ? purchaseCurrencyCode
    : account?.currency;
  const accountPlaces =
    accountCurrency === undefined ? 4 : decimalPlacesForCurrency(accountCurrency);

  const sourcePlaces = sourceAccount === undefined ? 4 : decimalPlacesForCurrency(sourceAccount.currency);
  const destinationPlaces =
    destinationAccount === undefined ? 4 : decimalPlacesForCurrency(destinationAccount.currency);

  const tagOptions = tagsForSelection(tags, values.tagIds);
  const rated = crossCurrency
    ? deriveRate(values.amountReceived, values.amountSent, effectiveFee === '' ? '0' : effectiveFee)
    : null;

  const serverCapError =
    isApiError(formError) && formError.code === 'REFUND_EXCEEDS_REMAINING'
      ? presentError(formError).message
      : null;
  let capLineIndex = -1;
  if (serverCapError !== null && purchaseInfo !== null) {
    const found = values.categoryLines.findIndex((line) => {
      if (line.categoryId === '') return false;
      const remaining = purchaseInfo.remainingByCategory.get(line.categoryId);
      if (remaining === undefined) return false;
      return isDecimalString(line.amount) && compareDecimals(line.amount, remaining) > 0;
    });
    if (found >= 0) {
      capLineIndex = found;
    } else {
      const firstNonEmpty = values.categoryLines.findIndex((line) => line.categoryId !== '');
      capLineIndex = firstNonEmpty >= 0 ? firstNonEmpty : 0;
    }
  }

  const present = formError === null ? null : presentError(formError, {
    notFoundMessage:
      mode === 'draft-edit'
        ? 'This draft has expired or is no longer available.'
        : mode === 'correct'
          ? 'That transaction could not be found.'
          : 'That item could not be found.',
  });

  const purchaseItems = (purchasesQuery.data?.items ?? []).filter(
    (transaction) => transaction.reversedById === null,
  );
  const notesError = fieldErrors['notes'];
  const notesDescribedBy =
    [notesHintId, notesError !== undefined ? notesErrorId : undefined]
      .filter((value): value is string => value !== undefined)
      .join(' ') || undefined;

  // --- render helpers -------------------------------------------------------------------------

  function renderTypeSelector(): ReactNode {
    const typeErrorId = `entry-type-error-${uid}`;
    return (
      <fieldset
        className="space-y-1.5"
        aria-describedby={fieldErrors['type'] !== undefined ? typeErrorId : undefined}
      >
        <legend className={LABEL_CLASSES}>Entry type</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {ENTRY_TYPES.map((type) => {
            const checked = values.type === type;
            const disabled = lockedType !== undefined;
            return (
              <label key={type} className={disabled ? 'cursor-not-allowed' : 'cursor-pointer'}>
                <input
                  type="radio"
                  name={`entry-type-${uid}`}
                  value={type}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => handleTypeChange(type)}
                  className="peer sr-only"
                />
                <span
                  className={cx(
                    'inline-flex items-center rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
                    'border-slate-500 bg-white text-slate-800 peer-checked:border-emerald-700 peer-checked:bg-emerald-700 peer-checked:text-white',
                    'peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-600 peer-focus-visible:ring-offset-2 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-200 dark:peer-checked:border-emerald-600 dark:peer-checked:bg-emerald-700',
                    disabled ? 'opacity-70' : false,
                  )}
                >
                  {ENTRY_TYPE_LABELS[type]}
                </span>
              </label>
            );
          })}
        </div>
        {lockedType !== undefined ? (
          <p className={HINT_CLASSES}>
            The type stays {ENTRY_TYPE_LABELS[lockedType]} so the replacement matches the original
            transaction.
          </p>
        ) : null}
        <FieldError id={typeErrorId} message={fieldErrors['type'] ?? null} />
      </fieldset>
    );
  }

  function renderRefundModeSelector(): ReactNode {
    if (values.type !== 'REFUND') return null;
    return (
      <fieldset className="space-y-1.5">
        <legend className={LABEL_CLASSES}>Refund type</legend>
        <div className="mt-1.5 flex flex-wrap gap-4">
          <label className="flex items-center gap-2 text-sm text-slate-800 dark:text-slate-200">
            <input
              type="radio"
              name={`refund-mode-${uid}`}
              value="UNLINKED"
              checked={values.refundMode === 'UNLINKED'}
              onChange={() => handleRefundModeChange('UNLINKED')}
            />
            Unlinked refund
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-800 dark:text-slate-200">
            <input
              type="radio"
              name={`refund-mode-${uid}`}
              value="LINKED"
              checked={values.refundMode === 'LINKED'}
              onChange={() => handleRefundModeChange('LINKED')}
            />
            Linked to a purchase
          </label>
        </div>
        <p className={HINT_CLASSES}>
          {values.refundMode === 'LINKED'
            ? 'Linked refunds use only the original purchase categories, stay within each remaining refundable amount and cannot be dated before the purchase.'
            : 'Unlinked refunds are for other categories in the account currency and do not reference a purchase.'}
        </p>
      </fieldset>
    );
  }

  function renderPurchaseSection(): ReactNode {
    if (!linked) return null;
    let content: ReactNode;
    if (values.originalTransactionId === '') {
      content = (
        <p className="text-sm text-slate-700 dark:text-slate-300">
          No original purchase selected yet. Choose the expense you are refunding.
        </p>
      );
    } else if (originalQuery.isPending) {
      content = <LoadingState label="Loading purchase…" />;
    } else if (originalQuery.isError) {
      const info = presentError(originalQuery.error, {
        notFoundMessage: 'That purchase could not be found.',
      });
      content = (
        <Alert variant="error" title={info.title}>
          <p>{info.message}</p>
          {info.requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {info.requestId}</p>
          ) : null}
        </Alert>
      );
    } else if (originalData !== undefined) {
      const currency = purchaseCurrency(originalData);
      const places = decimalPlacesForCurrency(currency);
      const amountText = formatMoney(purchaseAmount(originalData), numberFormat, {
        currency,
        decimalPlaces: places,
      });
      content = (
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            {formatDate(originalData.date, dateFormat)} · {originalData.payee ?? 'No payee'} ·{' '}
            {amountText}
          </p>
          {originalData.type !== 'EXPENSE' ? (
            <Alert variant="error">
              This transaction is not an expense and cannot be refunded. Choose another purchase.
            </Alert>
          ) : null}
          {purchaseReversed ? (
            <Alert variant="warning">
              This purchase has already been reversed, so it cannot be refunded.
            </Alert>
          ) : null}
        </div>
      );
    } else {
      content = null;
    }
    const purchaseErrorId = `entry-original-transaction-error-${uid}`;
    const purchaseError = fieldErrors['originalTransactionId'] ?? null;
    return (
      <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Original purchase
          </h2>
          <Button
            variant="secondary"
            size="sm"
            aria-describedby={purchaseError !== null ? purchaseErrorId : undefined}
            onClick={() => setPickerOpen(true)}
          >
            {values.originalTransactionId === '' ? 'Choose purchase' : 'Change purchase'}
          </Button>
        </div>
        {content}
        <FieldError id={purchaseErrorId} message={purchaseError} />
      </div>
    );
  }

  function renderCategories(): ReactNode {
    if (values.type === 'TRANSFER') return null;
    const groupError = fieldErrors['categories'] ?? null;
    const showLiveMismatch = liveCheck !== null && !liveCheck.matches && groupError === null;
    const liveMessage = showLiveMismatch ? 'Category amounts must add up to the amount.' : null;
    const errorId = `entry-categories-error-${uid}`;
    const hasGroupMessage = groupError !== null || liveMessage !== null;
    const describedBy = hasGroupMessage ? errorId : undefined;

    const purchaseCapOptions =
      linked && purchaseInfo !== null
        ? [...purchaseInfo.categoryIds].map((categoryId) => {
            const category = categoriesById.get(categoryId);
            const remaining = purchaseInfo.remainingByCategory.get(categoryId) ?? '0';
            const remainingText = formatMoney(remaining, numberFormat, {
              currency: purchaseInfo.currency,
              decimalPlaces: decimalPlacesForCurrency(purchaseInfo.currency),
            });
            const base = category === undefined ? categoryId : categoryLabel(category);
            return {
              value: categoryId,
              label: `${base} — refundable ${remainingText}`,
            };
          })
        : null;

    return (
      <fieldset
        className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
        aria-describedby={describedBy}
      >
        <legend className={cx(LABEL_CLASSES, 'px-1')}>
          {values.type === 'REFUND' ? 'Refund categories' : 'Categories'}
        </legend>
        {linked && purchaseInfo === null ? (
          <p className={HINT_CLASSES}>
            Choose the original purchase first to see its categories and remaining refundable
            amounts.
          </p>
        ) : null}
        <div className="space-y-3">
          {values.categoryLines.map((line, index) => {
            const number = index + 1;
            let options: SelectOption[];
            if (linked) {
              options = withCurrentCategory(
                purchaseCapOptions ?? [],
                categoriesById,
                line.categoryId,
                ' (not in purchase)',
              );
            } else {
              options = withCurrentCategory(
                categoryOptionsForKind(categories, requiredKind),
                categoriesById,
                line.categoryId,
              );
            }
            const cap =
              linked && purchaseInfo !== null && line.categoryId !== ''
                ? purchaseInfo.remainingByCategory.get(line.categoryId)
                : undefined;
            const capText =
              cap === undefined || purchaseInfo === null
                ? null
                : `Remaining refundable: ${formatMoney(cap, numberFormat, {
                    currency: purchaseInfo.currency,
                    decimalPlaces: decimalPlacesForCurrency(purchaseInfo.currency),
                  })}`;
            const lineAmountError =
              fieldErrors[`categories[${index}].amount`] ??
              (serverCapError !== null && capLineIndex === index ? serverCapError : null);

            return (
              <div
                key={line.key}
                className="space-y-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-800"
              >
                <div className="flex flex-wrap items-end gap-3">
                  <Select
                    label={`Category ${String(number)}`}
                    value={line.categoryId}
                    placeholder="Choose a category"
                    options={options}
                    containerClassName="min-w-56 flex-1"
                    error={fieldErrors[`categories[${index}].categoryId`] ?? null}
                    onChange={(event) =>
                      updateCategoryLine(line.key, index, { categoryId: event.target.value })
                    }
                  />
                  <MoneyInput
                    label={`Amount ${String(number)}`}
                    value={line.amount}
                    onValueChange={(amount) => updateCategoryLine(line.key, index, { amount })}
                    decimalPlaces={accountPlaces}
                    currency={accountCurrency}
                    mode="POSITIVE"
                    error={lineAmountError}
                    containerClassName="w-44"
                  />
                  {values.categoryLines.length > 1 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove category line ${String(number)}`}
                      onClick={() => removeCategoryLine(index)}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
                {capText !== null ? <p className={HINT_CLASSES}>{capText}</p> : null}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" onClick={addCategoryLine}>
            Add category line
          </Button>
          {liveCheck !== null ? (
            <p className="text-sm text-slate-700 dark:text-slate-300" role="status">
              {liveCheck.matches
                ? 'Category amounts match the entry amount.'
                : `Category amounts are ${formatMoney(
                    liveCheck.difference,
                    numberFormat,
                    accountCurrency === undefined
                      ? { decimalPlaces: accountPlaces }
                      : { currency: accountCurrency, decimalPlaces: accountPlaces },
                  )} ${
                    compareDecimals(liveCheck.sum, values.amount) > 0 ? 'over' : 'short of'
                  } the entry amount.`}
            </p>
          ) : null}
        </div>
        <FieldError id={errorId} message={groupError ?? liveMessage} />
      </fieldset>
    );
  }

  function renderTransferFields(): ReactNode {
    if (values.type !== 'TRANSFER') return null;
    const sourceOptions = withCurrentAccount(
      activeAccountOptions(accounts),
      accountsById,
      values.sourceAccountId,
    );
    const destinationOptions = withCurrentAccount(
      activeAccountOptions(accounts).filter((option) => option.value !== values.sourceAccountId),
      accountsById,
      values.destinationAccountId,
    );
    const bankToCashDefault =
      sourceAccount?.type === 'BANK' &&
      destinationAccount?.type === 'CASH' &&
      !crossCurrency;
    const feeHintSame = `Affects new transactions only. ${
      bankToCashDefault
        ? `Starts at the source bank's withdrawal fee${
            sourceAccount?.withdrawalFee != null ? ` (${sourceAccount.withdrawalFee})` : ''
          }; edit it or enter 0 to waive it.`
        : 'For bank-to-cash transfers this starts as the source account withdrawal fee; edit it or enter 0 to waive it.'
    }`;
    return (
      <>
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Source account"
            value={values.sourceAccountId}
            placeholder="Choose a source account"
            options={sourceOptions}
            error={fieldErrors['sourceAccountId'] ?? null}
            onChange={(event) => handleSourceAccountChange(event.target.value)}
          />
          <Select
            label="Destination account"
            value={values.destinationAccountId}
            placeholder="Choose a destination account"
            options={destinationOptions}
            error={fieldErrors['destinationAccountId'] ?? null}
            onChange={(event) => handleDestinationAccountChange(event.target.value)}
          />
        </div>
        {crossCurrency ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <MoneyInput
                label="Amount sent"
                value={values.amountSent}
                onValueChange={(amountSent) => {
                  updateValue({ amountSent });
                  clearFieldErrors('amountSent', 'fee');
                }}
                decimalPlaces={sourcePlaces}
                currency={sourceAccount?.currency}
                mode="POSITIVE"
                hint={`Includes the fee. Entered in ${sourceAccount?.currency ?? 'the source currency'}.`}
                error={fieldErrors['amountSent'] ?? null}
              />
              <MoneyInput
                label="Fee"
                value={effectiveFee}
                onValueChange={(fee) => {
                  updateValue({ fee, feeTouched: true });
                  clearFieldErrors('fee');
                }}
                decimalPlaces={sourcePlaces}
                currency={sourceAccount?.currency}
                mode="NON_NEGATIVE"
                hint={`In ${sourceAccount?.currency ?? 'the source currency'}. Defaults to 0 and must be less than the amount sent. Affects new transactions only.`}
                error={fieldErrors['fee'] ?? null}
              />
              <MoneyInput
                label="Amount received"
                value={values.amountReceived}
                onValueChange={(amountReceived) => {
                  updateValue({ amountReceived });
                  clearFieldErrors('amountReceived');
                }}
                decimalPlaces={destinationPlaces}
                currency={destinationAccount?.currency}
                mode="POSITIVE"
                hint={`Entered in ${destinationAccount?.currency ?? 'the destination currency'}.`}
                error={fieldErrors['amountReceived'] ?? null}
              />
            </div>
            <div
              role="status"
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {rated !== null && sourceAccount !== undefined && destinationAccount !== undefined ? (
                <p>
                  Derived rate: 1 {sourceAccount.currency} = {rated} {destinationAccount.currency}
                </p>
              ) : (
                <p>
                  Enter amount sent, fee and amount received to see the derived rate
                  (amount received ÷ (amount sent − fee), rounded half-up to at most 10 decimal
                  places).
                </p>
              )}
            </div>
          </>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <MoneyInput
              label="Amount"
              value={values.amount}
              onValueChange={(amount) => {
                updateValue({ amount });
                clearFieldErrors('amount');
              }}
              decimalPlaces={sourcePlaces}
              currency={sourceAccount?.currency}
              mode="POSITIVE"
              error={fieldErrors['amount'] ?? null}
            />
            <MoneyInput
              label="Fee"
              value={effectiveFee}
              onValueChange={(fee) => {
                updateValue({ fee, feeTouched: true });
                clearFieldErrors('fee');
              }}
              decimalPlaces={sourcePlaces}
              currency={sourceAccount?.currency}
              mode="NON_NEGATIVE"
              hint={feeHintSame}
              error={fieldErrors['fee'] ?? null}
            />
          </div>
        )}
      </>
    );
  }

  function renderAmountEntryFields(): ReactNode {
    if (values.type === 'TRANSFER') return null;
    return (
      <>
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Account"
            value={accountSelectValue}
            placeholder="Choose an account"
            options={accountOptions}
            hint={
              linked && purchaseCurrencyCode !== ''
                ? `Refunds for this purchase must use a ${purchaseCurrencyCode} account.`
                : linked
                  ? 'Choose the original purchase first to see accounts in its currency.'
                  : undefined
            }
            error={fieldErrors['accountId'] ?? null}
            onChange={(event) => {
              updateValue({ accountId: event.target.value });
              clearFieldErrors('accountId');
            }}
          />
          <MoneyInput
            label="Amount"
            value={values.amount}
            onValueChange={(amount) => {
              updateValue({ amount });
              clearFieldErrors('amount');
            }}
            decimalPlaces={accountPlaces}
            currency={accountCurrency}
            mode="POSITIVE"
            error={fieldErrors['amount'] ?? null}
          />
        </div>
      </>
    );
  }

  function renderTags(): ReactNode {
    const count = values.tagIds.length;
    const tagErrorId = `entry-tags-error-${uid}`;
    const tagError = fieldErrors['tagIds'];
    return (
      <fieldset
        className="space-y-2"
        aria-describedby={tagError !== undefined ? tagErrorId : undefined}
      >
        <legend className={LABEL_CLASSES}>Tags</legend>
        <p className={HINT_CLASSES}>
          {count} of {String(MAX_TAGS_PER_ENTRY)} tags selected. Up to {String(MAX_TAGS_PER_ENTRY)}{' '}
          tags can be attached.
        </p>
        {tagOptions.length === 0 ? (
          <p className={HINT_CLASSES}>
            No tags yet.{' '}
            <Link
              to="/tags"
              className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400"
            >
              Manage tags
            </Link>
          </p>
        ) : (
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {tagOptions.map((tag) => {
              const checked = values.tagIds.includes(tag.id);
              const archived = tag.archivedAt !== null;
              return (
                <Checkbox
                  key={tag.id}
                  label={archived ? `${tag.name} (archived)` : tag.name}
                  checked={checked}
                  disabled={!checked && count >= MAX_TAGS_PER_ENTRY}
                  onChange={(event) => toggleTag(tag.id, event.target.checked)}
                />
              );
            })}
          </div>
        )}
        <FieldError id={tagErrorId} message={tagError ?? null} />
      </fieldset>
    );
  }

  const busy = submitting !== null;

  return (
    <div className="space-y-4">
      {mode === 'correct' && correctionId !== undefined ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-600 dark:bg-amber-950 dark:text-amber-100">
          <p>
            Correcting transaction {correctionId} — this reverses and replaces it atomically
          </p>
          <Link
            to="/entry"
            replace
            className="font-medium text-amber-950 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 dark:text-amber-100"
          >
            Stop correcting
          </Link>
        </div>
      ) : null}

      {success !== null && success.kind === 'posted' ? (
        <Alert variant="success" title="Entry posted">
          <p>
            Transaction ID: <span className="font-mono text-xs">{success.txn.id}</span>
          </p>
          {success.replayed ? (
            <p className="mt-1 text-xs opacity-80">
              This response was replayed from the earlier identical submission.
            </p>
          ) : null}
        </Alert>
      ) : null}
      {success !== null && success.kind === 'posted' && success.txn.warnings.length > 0 ? (
        <Alert variant="warning" title="Posted with warnings">
          <ul className="list-disc space-y-1 pl-5">
            {success.txn.warnings.map((warning) => (
              <li key={warning}>{WARNING_MESSAGES[warning]}</li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {success !== null && success.kind === 'draft' ? (
        <Alert variant="success" title="Draft saved">
          <p>
            Draft ID: <span className="font-mono text-xs">{success.draft.id}</span> · expires{' '}
            {formatExpiryDate(success.draft.expiresAt, timeZone, dateFormat)} (90 days after the
            last edit)
          </p>
          <p className="mt-1">
            <Link
              to="/drafts"
              className="font-medium underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400"
            >
              Go to Drafts
            </Link>{' '}
            to edit, discard or post it.
          </p>
        </Alert>
      ) : null}

      {present !== null ? (
        <Alert variant="error" title={present.title}>
          <p>{present.message}</p>
          {present.details.length > 0 ? (
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {present.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          ) : null}
          {present.requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {present.requestId}</p>
          ) : null}
        </Alert>
      ) : null}

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-5">
        {renderTypeSelector()}
        {renderRefundModeSelector()}

        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          {SAFETY_CUE}
        </p>

        <DateInput
          label="Effective date"
          value={values.date}
          onValueChange={(date) => {
            updateValue({ date });
            clearFieldErrors('date');
          }}
          minDate={minDate}
          maxDate={today}
          hint={`YYYY-MM-DD. Between ${minDate} and ${today} (${timeZone}).`}
          error={fieldErrors['date'] ?? null}
        />

        {renderPurchaseSection()}
        {values.type === 'TRANSFER' ? renderTransferFields() : renderAmountEntryFields()}
        {renderCategories()}

        <TextField
          label="Payee"
          name="payee"
          value={values.payee}
          onChange={(event) => {
            updateValue({ payee: event.target.value });
            clearFieldErrors('payee');
          }}
          hint={`Optional. Up to ${String(PAYEE_MAX_LENGTH)} characters.`}
          error={fieldErrors['payee'] ?? null}
        />

        <div className="space-y-1.5">
          <label htmlFor={notesId} className={LABEL_CLASSES}>
            Notes
          </label>
          <textarea
            id={notesId}
            name="notes"
            rows={3}
            value={values.notes}
            aria-invalid={notesError !== undefined ? true : undefined}
            aria-describedby={notesDescribedBy}
            onChange={(event) => {
              updateValue({ notes: event.target.value });
              clearFieldErrors('notes');
            }}
            className={cx(INPUT_CLASSES, 'min-h-20')}
          />
          <p id={notesHintId} className={HINT_CLASSES}>
            Optional. Up to {String(NOTES_MAX_LENGTH)} characters.
          </p>
          <FieldError id={notesErrorId} message={notesError ?? null} />
        </div>

        {renderTags()}

        <div className="flex flex-wrap items-center gap-3">
          {mode === 'draft-edit' ? (
            <>
              <Button type="submit" loading={submitting === 'draft-edit'} disabled={busy}>
                Save changes
              </Button>
              <Button variant="secondary" onClick={onCancelDraftEdit} disabled={busy}>
                Cancel
              </Button>
            </>
          ) : mode === 'correct' ? (
            <Button type="submit" loading={submitting === 'correct'} disabled={busy}>
              Post correction
            </Button>
          ) : (
            <>
              <Button type="submit" loading={submitting === 'post'} disabled={busy}>
                Post now
              </Button>
              <Button
                variant="secondary"
                loading={submitting === 'draft'}
                disabled={busy}
                onClick={() => void handleSaveDraft()}
              >
                Save draft
              </Button>
            </>
          )}
        </div>
        {fieldErrors['body'] !== undefined || fieldErrors['replacement'] !== undefined ? (
          <FieldError
            message={fieldErrors['replacement'] ?? fieldErrors['body'] ?? null}
          />
        ) : null}
      </form>

      <Dialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="Choose the original purchase"
        description="Recent expenses you can link this refund to. Reversed purchases are not listed."
        size="lg"
        footer={
          <Button variant="secondary" onClick={() => setPickerOpen(false)}>
            Cancel
          </Button>
        }
      >
        {purchasesQuery.isPending ? (
          <LoadingState label="Loading purchases…" />
        ) : purchasesQuery.isError ? (
          <ErrorState
            error={purchasesQuery.error}
            title="Could not load purchases"
            onRetry={() => void purchasesQuery.refetch()}
          />
        ) : purchaseItems.length === 0 ? (
          <EmptyState
            title="No refundable expenses"
            description="Post an expense first, then come back to link a refund to it."
          />
        ) : (
          <ul className="space-y-2">
            {purchaseItems.map((transaction) => {
              const currency = purchaseCurrency(transaction);
              const places = decimalPlacesForCurrency(currency);
              const amountText = formatMoney(purchaseAmount(transaction), numberFormat, {
                currency,
                decimalPlaces: places,
              });
              const categoryNames = [...purchaseCategoryAmounts(transaction).keys()]
                .map((categoryId) => categoriesById.get(categoryId)?.name ?? 'Unknown category')
                .join(', ');
              return (
                <li key={transaction.id}>
                  <button
                    type="button"
                    onClick={() => handleSelectPurchase(transaction)}
                    className="w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-left text-sm text-slate-900 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="block font-medium">
                      {formatDate(transaction.date, dateFormat)} · {transaction.payee ?? 'No payee'}{' '}
                      · {amountText}
                    </span>
                    <span className="block text-xs text-slate-600 dark:text-slate-400">
                      {categoryNames === '' ? 'No categories' : categoryNames}
                      {transaction.id === values.originalTransactionId ? ' · currently linked' : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>
    </div>
  );
}
