// Advisory client-side validation mirroring the API's EntryInput and DraftInput rules
// (apps/api/src/ledger/transactions/entry-validation.ts and drafts/draft.validation.ts). The
// server stays authoritative and its 422 field errors are mapped onto the same paths.
import { isValidIsoDate } from '../../lib/format';
import { validateMoneyString } from '../../lib/money';
import { validateDateString } from '../../lib/validation';
import type { AccountDto, CategoryDto } from '../../lib/ledger-types';
import {
  MAX_TAGS_PER_ENTRY,
  MIN_ENTRY_DATE,
  NOTES_MAX_LENGTH,
  PAYEE_MAX_LENGTH,
} from './entry-constants';
import { compareDecimals, sumDecimals } from './decimal';
import type { FormValues } from './form-values';

export type FieldErrors = Record<string, string>;

export interface PurchaseValidationInfo {
  readonly date: string;
  readonly currency: string;
  readonly categoryIds: ReadonlySet<string>;
  readonly remainingByCategory: ReadonlyMap<string, string>;
  /** Advisory reason the purchase cannot be refunded (wrong type or reversed), or null. */
  readonly refusal: string | null;
}

export interface PostValidationContext {
  readonly today: string;
  readonly decimalPlacesFor: (currency: string) => number;
  readonly accountsById: ReadonlyMap<string, AccountDto>;
  readonly categoriesById: ReadonlyMap<string, CategoryDto>;
  readonly crossCurrency: boolean;
  readonly purchase: PurchaseValidationInfo | null;
}

function setError(errors: FieldErrors, key: string, message: string): void {
  if (errors[key] === undefined) errors[key] = message;
}

function codePointLength(value: string): number {
  return [...value].length;
}

interface MoneyCheckOptions {
  readonly decimalPlaces: number;
  readonly currency?: string | undefined;
  readonly mode: 'POSITIVE' | 'NON_NEGATIVE' | 'SIGNED';
}

function checkMoney(
  errors: FieldErrors,
  key: string,
  value: string,
  options: MoneyCheckOptions,
): boolean {
  const result = validateMoneyString(value, {
    decimalPlaces: options.decimalPlaces,
    mode: options.mode,
    ...(options.currency === undefined ? {} : { currency: options.currency }),
  });
  if (!result.ok) {
    setError(errors, key, result.message);
    return false;
  }
  return true;
}

function validateCommon(values: FormValues, errors: FieldErrors): void {
  if (codePointLength(values.payee) > PAYEE_MAX_LENGTH) {
    setError(errors, 'payee', `Payee must be at most ${String(PAYEE_MAX_LENGTH)} characters.`);
  }
  if (codePointLength(values.notes) > NOTES_MAX_LENGTH) {
    setError(errors, 'notes', `Notes must be at most ${String(NOTES_MAX_LENGTH)} characters.`);
  }
  if (values.tagIds.length > MAX_TAGS_PER_ENTRY) {
    setError(errors, 'tagIds', `At most ${String(MAX_TAGS_PER_ENTRY)} tags are allowed.`);
  } else if (new Set(values.tagIds).size !== values.tagIds.length) {
    setError(errors, 'tagIds', 'Tags must be unique.');
  }
}

export function minDateFor(
  values: Pick<FormValues, 'type' | 'refundMode'>,
  purchaseDate: string | null,
): string {
  if (values.type === 'REFUND' && values.refundMode === 'LINKED' && purchaseDate !== null) {
    return purchaseDate > MIN_ENTRY_DATE ? purchaseDate : MIN_ENTRY_DATE;
  }
  return MIN_ENTRY_DATE;
}

// Validates a complete EntryInput before "Post now" / "Post correction".
export function validatePostValues(values: FormValues, ctx: PostValidationContext): FieldErrors {
  const errors: FieldErrors = {};

  const dateCheck = validateDateString(values.date, {
    minDate: minDateFor(values, ctx.purchase?.date ?? null),
    maxDate: ctx.today,
  });
  if (!dateCheck.ok) setError(errors, 'date', dateCheck.message);
  validateCommon(values, errors);

  if (values.type === 'INCOME' || values.type === 'EXPENSE' || values.type === 'REFUND') {
    const account = ctx.accountsById.get(values.accountId);
    if (values.accountId === '') setError(errors, 'accountId', 'Choose an account.');
    const currency = account?.currency;
    const decimalPlaces = currency === undefined ? 4 : ctx.decimalPlacesFor(currency);
    const amountOk = checkMoney(errors, 'amount', values.amount, {
      decimalPlaces,
      currency,
      mode: 'POSITIVE',
    });

    const linked =
      values.type === 'REFUND' && values.refundMode === 'LINKED';
    if (linked) {
      if (values.originalTransactionId === '') {
        setError(errors, 'originalTransactionId', 'Choose the original purchase.');
      } else if (ctx.purchase === null) {
        setError(
          errors,
          'originalTransactionId',
          'The original purchase is not loaded. Choose the purchase again.',
        );
      } else if (ctx.purchase.refusal !== null) {
        setError(errors, 'originalTransactionId', ctx.purchase.refusal);
      } else if (
        ctx.purchase.currency !== '' &&
        currency !== undefined &&
        currency !== ctx.purchase.currency
      ) {
        setError(
          errors,
          'accountId',
          `Choose an account in ${ctx.purchase.currency} to refund this purchase.`,
        );
      }
    }

    const requiredKind = values.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    const seen = new Set<string>();
    let linesValid = true;
    let nonEmptyLines = 0;
    const lineAmounts: string[] = [];
    values.categoryLines.forEach((line, index) => {
      if (line.categoryId === '' && line.amount === '') return;
      nonEmptyLines += 1;
      if (line.categoryId === '') {
        setError(errors, `categories[${index}].categoryId`, 'Choose a category.');
        linesValid = false;
      } else if (seen.has(line.categoryId)) {
        setError(errors, `categories[${index}].categoryId`, 'Category lines must be unique.');
        linesValid = false;
      } else {
        seen.add(line.categoryId);
        if (linked && ctx.purchase !== null) {
          if (!ctx.purchase.categoryIds.has(line.categoryId)) {
            setError(
              errors,
              `categories[${index}].categoryId`,
              'Choose a category from the original purchase.',
            );
            linesValid = false;
          }
        } else if (!linked) {
          const category = ctx.categoriesById.get(line.categoryId);
          if (category !== undefined && category.kind !== requiredKind) {
            setError(
              errors,
              `categories[${index}].categoryId`,
              `Choose a ${requiredKind === 'INCOME' ? 'income' : 'expense'} category.`,
            );
            linesValid = false;
          }
        }
      }
      const lineOk = checkMoney(errors, `categories[${index}].amount`, line.amount, {
        decimalPlaces,
        currency,
        mode: 'POSITIVE',
      });
      if (!lineOk) {
        linesValid = false;
      } else {
        lineAmounts.push(line.amount);
        if (linked && ctx.purchase !== null && line.categoryId !== '') {
          const remaining = ctx.purchase.remainingByCategory.get(line.categoryId);
          if (remaining !== undefined && compareDecimals(line.amount, remaining) > 0) {
            setError(
              errors,
              `categories[${index}].amount`,
              `Refund exceeds the remaining refundable amount (${remaining}).`,
            );
            linesValid = false;
          }
        }
      }
    });
    if (nonEmptyLines === 0) {
      setError(errors, 'categories', 'Add at least one category.');
    } else if (linesValid && amountOk && lineAmounts.length === nonEmptyLines) {
      if (compareDecimals(sumDecimals(lineAmounts), values.amount) !== 0) {
        setError(errors, 'categories', 'Category amounts must add up to the amount.');
      }
    }
    return errors;
  }

  // TRANSFER
  const source = ctx.accountsById.get(values.sourceAccountId);
  const destination = ctx.accountsById.get(values.destinationAccountId);
  if (values.sourceAccountId === '') setError(errors, 'sourceAccountId', 'Choose a source account.');
  if (values.destinationAccountId === '') {
    setError(errors, 'destinationAccountId', 'Choose a destination account.');
  } else if (
    values.sourceAccountId !== '' &&
    values.destinationAccountId === values.sourceAccountId
  ) {
    setError(errors, 'destinationAccountId', 'Choose a different destination account.');
  }
  const sourcePlaces = source === undefined ? 4 : ctx.decimalPlacesFor(source.currency);
  const destinationPlaces =
    destination === undefined ? 4 : ctx.decimalPlacesFor(destination.currency);

  if (ctx.crossCurrency) {
    const sentOk = checkMoney(errors, 'amountSent', values.amountSent, {
      decimalPlaces: sourcePlaces,
      currency: source?.currency,
      mode: 'POSITIVE',
    });
    const feeOk =
      values.fee === ''
        ? true
        : checkMoney(errors, 'fee', values.fee, {
            decimalPlaces: sourcePlaces,
            currency: source?.currency,
            mode: 'NON_NEGATIVE',
          });
    if (sentOk && feeOk) {
      const feeValue = values.fee === '' ? '0' : values.fee;
      if (compareDecimals(feeValue, values.amountSent) >= 0) {
        setError(errors, 'fee', 'Fee must be less than the amount sent.');
      }
    }
    checkMoney(errors, 'amountReceived', values.amountReceived, {
      decimalPlaces: destinationPlaces,
      currency: destination?.currency,
      mode: 'POSITIVE',
    });
  } else {
    checkMoney(errors, 'amount', values.amount, {
      decimalPlaces: sourcePlaces,
      currency: source?.currency,
      mode: 'POSITIVE',
    });
    if (values.fee !== '') {
      checkMoney(errors, 'fee', values.fee, {
        decimalPlaces: sourcePlaces,
        currency: source?.currency,
        mode: 'NON_NEGATIVE',
      });
    }
  }
  return errors;
}

// Drafts are incomplete EntryInputs: present fields must be well-formed (the API validates
// format only and defers completeness and sum checks to POST /transaction-drafts/{id}/post).
export function validateDraftValues(values: FormValues): FieldErrors {
  const errors: FieldErrors = {};
  if (values.date !== '' && !isValidIsoDate(values.date)) {
    const result = validateDateString(values.date);
    if (!result.ok) setError(errors, 'date', result.message);
  }
  validateCommon(values, errors);

  const places = 4;
  if (values.type === 'TRANSFER') {
    if (values.amount !== '') {
      checkMoney(errors, 'amount', values.amount, { decimalPlaces: places, mode: 'POSITIVE' });
    }
    if (values.amountSent !== '') {
      checkMoney(errors, 'amountSent', values.amountSent, {
        decimalPlaces: places,
        mode: 'POSITIVE',
      });
    }
    if (values.amountReceived !== '') {
      checkMoney(errors, 'amountReceived', values.amountReceived, {
        decimalPlaces: places,
        mode: 'POSITIVE',
      });
    }
    if (values.fee !== '') {
      checkMoney(errors, 'fee', values.fee, { decimalPlaces: places, mode: 'NON_NEGATIVE' });
    }
    return errors;
  }

  if (values.amount !== '') {
    checkMoney(errors, 'amount', values.amount, { decimalPlaces: places, mode: 'POSITIVE' });
  }
  const seen = new Set<string>();
  values.categoryLines.forEach((line, index) => {
    if (line.categoryId === '' && line.amount === '') return;
    if (line.categoryId === '') {
      setError(errors, `categories[${index}].categoryId`, 'Choose a category or remove the line.');
    } else if (seen.has(line.categoryId)) {
      setError(errors, `categories[${index}].categoryId`, 'Category lines must be unique.');
    } else {
      seen.add(line.categoryId);
    }
    if (line.amount === '') {
      setError(errors, `categories[${index}].amount`, 'Enter an amount or remove the line.');
    } else {
      checkMoney(errors, `categories[${index}].amount`, line.amount, {
        decimalPlaces: places,
        mode: 'POSITIVE',
      });
    }
  });
  return errors;
}
