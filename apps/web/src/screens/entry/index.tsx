// New entry screen (#/entry): create entries for every type and, via query parameters, open
// LINKED REFUND (?type=refund&original={transactionId}) or CORRECTION (?correct={transactionId})
// modes. The form itself lives in ./entry-form and is reused by the Drafts screen for editing.
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert } from '../../components/Alert';
import { Link } from '../../components/Router';
import { ErrorState, LoadingState } from '../../components/States';
import { apiGet } from '../../lib/api-client';
import { useLocation } from '../../lib/router';
import type { EntryType, RefundMode, TransactionDto } from '../../lib/ledger-types';
import { isEntryType } from './entry-constants';
import { EntryForm } from './entry-form';
import { prefillFromTransaction } from './form-values';

function parseTypeParam(raw: string | null): EntryType | null {
  if (raw === null) return null;
  const upper = raw.trim().toUpperCase();
  return isEntryType(upper) ? upper : null;
}

const ACTION_LINK_CLASSES =
  'inline-flex items-center justify-center rounded-lg border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800';

function CorrectionEntry({ transactionId }: { readonly transactionId: string }) {
  const query = useQuery({
    queryKey: ['entry', 'correction', transactionId],
    queryFn: () => apiGet<TransactionDto>(`/transactions/${transactionId}`),
  });

  if (query.isPending) {
    return <LoadingState label="Loading transaction…" />;
  }
  if (query.isError) {
    return (
      <div className="space-y-4">
        <ErrorState
          error={query.error}
          title="Could not load the transaction to correct"
          onRetry={() => void query.refetch()}
        />
        <Link to="/entry" replace className={ACTION_LINK_CLASSES}>
          Start a new entry
        </Link>
      </div>
    );
  }
  const transaction = query.data;
  if (transaction === undefined) return null;
  if (transaction.type === 'REVERSAL' || transaction.type === 'OPENING_BALANCE') {
    return (
      <div className="space-y-4">
        <Alert variant="error" title="Not correctable">
          Only posted entries that are not reversals or opening balances can be corrected.
          Opening balances are changed from the Accounts screen.
        </Alert>
        <Link to="/entry" replace className={ACTION_LINK_CLASSES}>
          Start a new entry
        </Link>
      </div>
    );
  }
  return (
    <EntryForm
      mode="correct"
      correctionId={transactionId}
      lockedType={transaction.type}
      initialValues={prefillFromTransaction(transaction)}
      excludeRefundId={transactionId}
    />
  );
}

export default function EntryScreen() {
  const location = useLocation();
  const correctId = location.query.get('correct');
  const rawType = location.query.get('type');
  const rawOriginal = location.query.get('original');

  let body: ReactNode;
  if (correctId !== null && correctId !== '') {
    body = <CorrectionEntry key={correctId} transactionId={correctId} />;
  } else {
    const typeFromParam = parseTypeParam(rawType);
    const original = rawOriginal !== null && rawOriginal !== '' ? rawOriginal : null;
    const type: EntryType = typeFromParam ?? (original !== null ? 'REFUND' : 'EXPENSE');
    const linkedOriginal = type === 'REFUND' ? original : null;
    const refundMode: RefundMode =
      type === 'REFUND' && linkedOriginal !== null ? 'LINKED' : 'UNLINKED';
    body = (
      <EntryForm
        key={`${type}|${refundMode}|${linkedOriginal ?? ''}`}
        mode="create"
        initialType={type}
        initialRefundMode={refundMode}
        initialOriginalId={linkedOriginal ?? undefined}
      />
    );
  }

  return (
    <section aria-labelledby="entry-heading" className="space-y-4">
      <h1 id="entry-heading" className="text-2xl font-semibold tracking-tight">
        New entry
      </h1>
      {body}
    </section>
  );
}
