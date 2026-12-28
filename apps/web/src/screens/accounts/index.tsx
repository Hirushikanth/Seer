import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Alert, Button, EmptyState, ErrorState, Link, LoadingState } from '../../components';
import {
  apiDeleteIdempotent,
  apiPostIdempotent,
  apiPutIdempotent,
  newIdempotencyKey,
} from '../../lib/api-client';
import { useCurrencies } from '../../lib/meta';
import { useLocation, useNavigate } from '../../lib/router';
import { useSession } from '../../lib/session-context';
import type { DateFormat, NumberFormat } from '../../lib/types';
import { AccountCard } from './AccountCard';
import { AccountDetailPanel } from './AccountDetailPanel';
import { AccountFormDialog } from './AccountFormDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { OpeningBalanceDialog } from './OpeningBalanceDialog';
import { accountMoney } from './account-display';
import { isRetryableWithSameKey } from './account-errors';
import { ACCOUNTS_QUERY_KEY, useAccounts } from './queries';
import type { Account } from '../../lib/ledger-types';

type DialogState =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly account: Account }
  | { readonly kind: 'archive'; readonly account: Account }
  | { readonly kind: 'unarchive'; readonly account: Account }
  | { readonly kind: 'delete'; readonly account: Account }
  | { readonly kind: 'openingBalance'; readonly account: Account }
  | { readonly kind: 'removeOpeningBalance'; readonly account: Account }
  | null;

const DEFAULT_NUMBER_FORMAT: NumberFormat = '1,234.56';
const DEFAULT_DATE_FORMAT: DateFormat = 'YYYY-MM-DD';

// Accounts screen (#/accounts): lists active and archived accounts, creates and edits
// accounts, archives/unarchives at zero balance, deletes never-posted accounts, and manages
// opening balances. #/accounts?id=<uuid> selects an account for the detail panel (which hosts
// opening-balance management and a deep link target for other screens).
export default function AccountsScreen() {
  const { user } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accountsQuery = useAccounts();
  const currencies = useCurrencies();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const actionKeyRef = useRef<string | null>(null);

  const numberFormat = user?.preferences.numberFormat ?? DEFAULT_NUMBER_FORMAT;
  const dateFormat = user?.preferences.dateFormat ?? DEFAULT_DATE_FORMAT;
  const timeZone = user?.timeZone ?? 'UTC';
  const defaultCurrency = user?.reportingCurrency ?? 'LKR';
  const currencyItems = currencies.data?.items ?? [];
  const selectedId = location.query.get('id');

  const items = accountsQuery.data?.items ?? [];
  const activeAccounts = items.filter((account) => account.status === 'ACTIVE');
  const archivedAccounts = items.filter((account) => account.status === 'ARCHIVED');
  const selectedAccount =
    selectedId === null ? null : (items.find((account) => account.id === selectedId) ?? null);

  const createOpen = dialog?.kind === 'create';
  const editTarget = dialog?.kind === 'edit' ? dialog.account : null;
  const openingTarget = dialog?.kind === 'openingBalance' ? dialog.account : null;
  const removeTarget = dialog?.kind === 'removeOpeningBalance' ? dialog.account : null;
  const archiveTarget = dialog?.kind === 'archive' ? dialog.account : null;
  const unarchiveTarget = dialog?.kind === 'unarchive' ? dialog.account : null;
  const deleteTarget = dialog?.kind === 'delete' ? dialog.account : null;

  function openDialog(next: Exclude<DialogState, null>): void {
    actionKeyRef.current = null;
    setNotice(null);
    setDialog(next);
  }

  function closeDialog(): void {
    setDialog(null);
  }

  function invalidateAccounts(): void {
    void queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
  }

  function handleSaved(saved: Account, mode: 'create' | 'edit'): void {
    setDialog(null);
    setNotice(
      mode === 'create' ? `Account created: ${saved.name}.` : `Account updated: ${saved.name}.`,
    );
    invalidateAccounts();
  }

  function confirmKey(): string {
    const key = actionKeyRef.current ?? newIdempotencyKey();
    actionKeyRef.current = key;
    return key;
  }

  function releaseKeyOnFailure(error: unknown): void {
    if (!isRetryableWithSameKey(error)) actionKeyRef.current = null;
  }

  async function archiveAccount(account: Account): Promise<void> {
    const key = confirmKey();
    try {
      await apiPostIdempotent<Account>(`/accounts/${account.id}/archive`, undefined, {
        idempotencyKey: key,
      });
    } catch (error) {
      releaseKeyOnFailure(error);
      throw error;
    }
    actionKeyRef.current = null;
    setDialog(null);
    setNotice(`Account archived: ${account.name}.`);
    invalidateAccounts();
  }

  async function unarchiveAccount(account: Account): Promise<void> {
    const key = confirmKey();
    try {
      await apiPostIdempotent<Account>(`/accounts/${account.id}/unarchive`, undefined, {
        idempotencyKey: key,
      });
    } catch (error) {
      releaseKeyOnFailure(error);
      throw error;
    }
    actionKeyRef.current = null;
    setDialog(null);
    setNotice(`Account unarchived: ${account.name}.`);
    invalidateAccounts();
  }

  async function deleteAccount(account: Account): Promise<void> {
    const key = confirmKey();
    try {
      await apiDeleteIdempotent<void>(`/accounts/${account.id}`, { idempotencyKey: key });
    } catch (error) {
      releaseKeyOnFailure(error);
      throw error;
    }
    actionKeyRef.current = null;
    setDialog(null);
    setNotice(`Account deleted: ${account.name}.`);
    if (selectedId === account.id) navigate('/accounts', { replace: true });
    invalidateAccounts();
  }

  async function removeOpeningBalance(account: Account): Promise<void> {
    const key = confirmKey();
    try {
      await apiPutIdempotent<Account>(
        `/accounts/${account.id}/opening-balance`,
        { openingBalance: null },
        { idempotencyKey: key },
      );
    } catch (error) {
      releaseKeyOnFailure(error);
      throw error;
    }
    actionKeyRef.current = null;
    setDialog(null);
    setNotice(`Opening balance removed for ${account.name}.`);
    invalidateAccounts();
  }

  function handleOpeningBalanceSaved(saved: Account): void {
    setDialog(null);
    setNotice(`Opening balance updated for ${saved.name}.`);
    invalidateAccounts();
  }

  function renderCard(account: Account) {
    return (
      <li key={account.id}>
        <AccountCard
          account={account}
          numberFormat={numberFormat}
          dateFormat={dateFormat}
          currencyItems={currencyItems}
          selected={selectedId === account.id}
          onEdit={(target) => {
            openDialog({ kind: 'edit', account: target });
          }}
          onArchive={(target) => {
            openDialog({ kind: 'archive', account: target });
          }}
          onUnarchive={(target) => {
            openDialog({ kind: 'unarchive', account: target });
          }}
          onDelete={(target) => {
            openDialog({ kind: 'delete', account: target });
          }}
        />
      </li>
    );
  }

  let listContent: React.ReactNode;
  if (accountsQuery.isPending) {
    listContent = <LoadingState label="Loading accounts…" />;
  } else if (accountsQuery.isError && accountsQuery.data === undefined) {
    listContent = (
      <ErrorState
        error={accountsQuery.error}
        title="Could not load accounts"
        onRetry={() => {
          void accountsQuery.refetch();
        }}
      />
    );
  } else if (items.length === 0) {
    listContent = (
      <EmptyState
        title="No accounts yet"
        description="Add your first account to start tracking balances, cards and opening balances."
        action={
          <Button
            onClick={() => {
              openDialog({ kind: 'create' });
            }}
          >
            Add your first account
          </Button>
        }
      />
    );
  } else {
    listContent = (
      <div className="space-y-6">
        {accountsQuery.isError ? (
          <Alert variant="error" title="Could not refresh accounts">
            <p>The list below may be out of date.</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => {
                void accountsQuery.refetch();
              }}
            >
              Try again
            </Button>
          </Alert>
        ) : null}

        {selectedId !== null && selectedAccount === null ? (
          <Alert variant="info">
            <p>
              That account was not found in your accounts list.{' '}
              <Link
                to="/accounts"
                className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
              >
                Show all accounts
              </Link>
            </p>
          </Alert>
        ) : null}

        {selectedAccount !== null ? (
          <AccountDetailPanel
            account={selectedAccount}
            numberFormat={numberFormat}
            dateFormat={dateFormat}
            currencyItems={currencyItems}
            onSetOpeningBalance={(target) => {
              openDialog({ kind: 'openingBalance', account: target });
            }}
            onRemoveOpeningBalance={(target) => {
              openDialog({ kind: 'removeOpeningBalance', account: target });
            }}
          />
        ) : null}

        <section aria-labelledby="active-accounts-heading" className="space-y-3">
          <h2 id="active-accounts-heading" className="text-lg font-semibold">
            Active accounts ({activeAccounts.length})
          </h2>
          {activeAccounts.length === 0 ? (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No active accounts. Unarchive an account or add a new one.
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">{activeAccounts.map(renderCard)}</ul>
          )}
        </section>

        {archivedAccounts.length > 0 ? (
          <section
            aria-labelledby="archived-accounts-heading"
            className="space-y-3 rounded-xl border border-dashed border-slate-300 bg-slate-100/60 p-4 dark:border-slate-700 dark:bg-slate-900/40"
          >
            <div>
              <h2 id="archived-accounts-heading" className="text-lg font-semibold">
                Archived accounts ({archivedAccounts.length})
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Archived accounts are kept for history and can’t be used for new entries.
                Unarchive one to use it again.
              </p>
            </div>
            <ul className="grid gap-3 sm:grid-cols-2">{archivedAccounts.map(renderCard)}</ul>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <section aria-labelledby="accounts-heading" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 id="accounts-heading" className="text-2xl font-semibold tracking-tight">
            Accounts
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Cash, bank, e-wallet and card accounts. Balances are shown in each account’s
            currency.
          </p>
        </div>
        <Button
          onClick={() => {
            openDialog({ kind: 'create' });
          }}
        >
          Add account
        </Button>
      </div>

      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      {listContent}

      {createOpen ? (
        <AccountFormDialog
          mode="create"
          currencies={currencies}
          timeZone={timeZone}
          defaultCurrency={defaultCurrency}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      ) : null}

      {editTarget !== null ? (
        <AccountFormDialog
          mode="edit"
          account={editTarget}
          currencies={currencies}
          timeZone={timeZone}
          defaultCurrency={defaultCurrency}
          onClose={closeDialog}
          onSaved={handleSaved}
        />
      ) : null}

      {openingTarget !== null ? (
        <OpeningBalanceDialog
          account={openingTarget}
          currencies={currencies}
          timeZone={timeZone}
          onClose={closeDialog}
          onSaved={handleOpeningBalanceSaved}
        />
      ) : null}

      {archiveTarget !== null ? (
        <ConfirmDialog
          title={`Archive ${archiveTarget.name}?`}
          description="Archived accounts stay for history but can’t be used for new entries."
          confirmLabel="Archive account"
          confirmVariant="primary"
          errorContext="archive"
          onCancel={closeDialog}
          onConfirm={() => archiveAccount(archiveTarget)}
        >
          <p className="text-sm text-slate-700 dark:text-slate-300">
            An account can only be archived when its balance is zero. If the balance is not
            zero, Seer will refuse and keep the account active.
          </p>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Current balance:{' '}
            <strong className="tabular-nums">
              {accountMoney(
                archiveTarget.balance,
                archiveTarget.currency,
                numberFormat,
                currencyItems,
              )}
            </strong>
          </p>
        </ConfirmDialog>
      ) : null}

      {unarchiveTarget !== null ? (
        <ConfirmDialog
          title={`Unarchive ${unarchiveTarget.name}?`}
          description="This account will become active again and can be used for new entries."
          confirmLabel="Unarchive account"
          confirmVariant="primary"
          errorContext="unarchive"
          onCancel={closeDialog}
          onConfirm={() => unarchiveAccount(unarchiveTarget)}
        />
      ) : null}

      {deleteTarget !== null ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.name}?`}
          description="Deleting an account can’t be undone."
          confirmLabel="Delete account"
          confirmVariant="danger"
          errorContext="delete"
          onCancel={closeDialog}
          onConfirm={() => deleteAccount(deleteTarget)}
        >
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Only accounts that have never had any postings (no transactions and no opening
            balance) can be deleted. If this account has history, Seer will refuse and you can
            archive it instead.
          </p>
        </ConfirmDialog>
      ) : null}

      {removeTarget !== null ? (
        <ConfirmDialog
          title={`Remove opening balance for ${removeTarget.name}?`}
          description="This reverses the current opening balance and leaves none. If the account has no opening balance, nothing changes."
          confirmLabel="Remove opening balance"
          confirmVariant="danger"
          errorContext="removeOpeningBalance"
          onCancel={closeDialog}
          onConfirm={() => removeOpeningBalance(removeTarget)}
        />
      ) : null}
    </section>
  );
}
