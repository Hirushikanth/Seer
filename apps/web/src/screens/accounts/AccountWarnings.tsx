import { Alert } from '../../components';
import type { CurrencyItem, NumberFormat } from '../../lib/types';
import { warningCopy } from './account-display';
import type { Account } from '../../lib/ledger-types';

export interface AccountWarningsProps {
  readonly account: Account;
  readonly numberFormat: NumberFormat;
  readonly currencyItems: readonly CurrencyItem[];
}

// Renders the API's warnings as accessible warning alerts (role="alert"): NEGATIVE_BALANCE
// for cash/bank/e-wallet accounts, CARD_OVERPAID for a positive card balance and
// OVER_CREDIT_LIMIT when the amount owed exceeds the configured limit.
export function AccountWarnings({ account, numberFormat, currencyItems }: AccountWarningsProps) {
  if (account.warnings.length === 0) return null;
  return (
    <div className="mt-3 space-y-2">
      {account.warnings.map((code) => {
        const copy = warningCopy(code, account, numberFormat, currencyItems);
        return (
          <Alert key={code} variant="warning" title={copy.title}>
            <p>{copy.body}</p>
          </Alert>
        );
      })}
    </div>
  );
}
