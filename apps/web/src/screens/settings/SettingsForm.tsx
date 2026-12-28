import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Select, type SelectOption } from '../../components/Select';
import { TextField } from '../../components/TextField';
import {
  apiErrorMessage,
  apiErrorRequestId,
  apiPatch,
  describeRateLimit,
  isApiError,
} from '../../lib/api-client';
import { applyTheme, resolveTheme } from '../../lib/format';
import { useSession } from '../../lib/session-context';
import { useTheme } from '../../lib/theme';
import type { CurrencyItem, ThemePreference, User } from '../../lib/types';
import {
  DATE_FORMAT_OPTIONS,
  NUMBER_FORMAT_OPTIONS,
  SETTINGS_QUERY_KEY,
  THEME_OPTIONS,
  buildSettingsPayload,
  formValuesFromUser,
  isEmptySettingsPayload,
  mapSettingsApiErrors,
  validateSettingsValues,
  type SettingsField,
  type SettingsFieldErrors,
  type SettingsFormValues,
} from './settings-payload';
import type { AccountOptionDto } from '../../lib/ledger-types';

const THEME_LABELS: Readonly<Record<ThemePreference, string>> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function settingsErrorMessage(error: unknown): string {
  if (isApiError(error) && error.status === 429) return describeRateLimit(error);
  return apiErrorMessage(error, 'Could not save settings. Please try again.');
}

export interface SettingsFormProps {
  readonly user: User;
  readonly accounts: readonly AccountOptionDto[];
  readonly currencies: readonly CurrencyItem[];
  readonly readOnly: boolean;
}

export function SettingsForm({ user, accounts, currencies, readOnly }: SettingsFormProps) {
  const session = useSession();
  const queryClient = useQueryClient();

  const [baseline, setBaseline] = useState<SettingsFormValues>(() => formValuesFromUser(user));
  const [values, setValues] = useState<SettingsFormValues>(() => formValuesFromUser(user));
  const [errors, setErrors] = useState<SettingsFieldErrors>({});
  const [generalError, setGeneralError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Theme previews immediately via the foundation's theme mechanism (resolves system/light/dark
  // and writes <html data-theme>). The shell's useTheme(preference) keeps it once the session
  // user is updated after a successful PATCH.
  const previewTheme = readOnly ? baseline.theme : values.theme;
  useTheme(previewTheme);

  // Re-apply the signed-in user's persisted theme if the screen unmounts before saving.
  const sessionThemeRef = useRef<ThemePreference | undefined>(session.user?.preferences.theme);
  useEffect(() => {
    sessionThemeRef.current = session.user?.preferences.theme;
  });
  useEffect(
    () => () => {
      applyTheme(resolveTheme(sessionThemeRef.current, systemPrefersDark()));
    },
    [],
  );

  const payload = useMemo(
    () => buildSettingsPayload(baseline, values),
    [baseline, values],
  );
  const dirty = !isEmptySettingsPayload(payload);

  const currencyOptions = useMemo<SelectOption[]>(
    () => currencies.map((item) => ({ value: item.code, label: item.code })),
    [currencies],
  );
  const dateFormatOptions = useMemo<SelectOption[]>(
    () => DATE_FORMAT_OPTIONS.map((format) => ({ value: format, label: format })),
    [],
  );
  const numberFormatOptions = useMemo<SelectOption[]>(
    () => NUMBER_FORMAT_OPTIONS.map((format) => ({ value: format, label: format })),
    [],
  );
  const themeOptions = useMemo<SelectOption[]>(
    () => THEME_OPTIONS.map((theme) => ({ value: theme, label: THEME_LABELS[theme] })),
    [],
  );
  const accountOptions = useMemo<SelectOption[]>(
    () => [
      { value: '', label: 'None' },
      ...accounts.map((account) => ({
        value: account.id,
        label: `${account.name} (${account.currency})${account.status === 'ARCHIVED' ? ' (archived)' : ''}`,
      })),
    ],
    [accounts],
  );

  function updateField(field: SettingsField, value: string): void {
    setValues((previous) => ({ ...previous, [field]: value }) as SettingsFormValues);
    setSaved(false);
    setGeneralError(null);
    setErrors((previous) => {
      if (previous[field] === undefined) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (readOnly || submitting) return;
    setSaved(false);
    setGeneralError(null);
    const nextErrors = validateSettingsValues(values);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    const body = buildSettingsPayload(baseline, values);
    if (isEmptySettingsPayload(body)) return;

    setSubmitting(true);
    try {
      const updated = await apiPatch<User>('/settings', body);
      const normalized = formValuesFromUser(updated);
      setBaseline(normalized);
      setValues(normalized);
      setErrors({});
      setSaved(true);
      // Update the session user the shell reads (theme/date/number preferences) immediately
      // without touching CSRF/device-reset/expiry state, then refresh session metadata
      // (pending device reset, expiry) from GET /session.
      session.updateUser(updated);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, updated);
      void session.refresh();
    } catch (error) {
      const mapped = mapSettingsApiErrors(error);
      setErrors(mapped.fieldErrors);
      setGeneralError(mapped.generalError);
    } finally {
      setSubmitting(false);
    }
  }

  const requestId = apiErrorRequestId(generalError);

  return (
    <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-6">
      {readOnly ? (
        <Alert variant="warning" title="Read-only: profile suspended">
          Settings cannot be changed while this profile is suspended.
        </Alert>
      ) : null}

      {!readOnly && saved && !dirty ? (
        <Alert variant="success" title="Settings saved">
          Your changes have been applied.
        </Alert>
      ) : null}

      {generalError !== null ? (
        <Alert variant="error" title="Could not save settings">
          <p>{settingsErrorMessage(generalError)}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}

      <fieldset disabled={readOnly} className="space-y-6">
        <legend className="sr-only">Account settings</legend>

        <section
          aria-labelledby="settings-profile-heading"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
        >
          <h2 id="settings-profile-heading" className="text-lg font-semibold">
            Profile
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Reporting currency"
              value={values.reportingCurrency}
              onChange={(event) => updateField('reportingCurrency', event.target.value)}
              options={currencyOptions}
              error={errors.reportingCurrency ?? null}
              hint="Used for net worth and reports."
              disabled={readOnly}
            />
            <TextField
              label="Time zone"
              value={values.timeZone}
              onChange={(event) => updateField('timeZone', event.target.value)}
              error={errors.timeZone ?? null}
              hint="IANA time zone identifier, for example Asia/Colombo."
              autoComplete="off"
              maxLength={64}
              disabled={readOnly}
            />
          </div>
        </section>

        <section
          aria-labelledby="settings-preferences-heading"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
        >
          <h2 id="settings-preferences-heading" className="text-lg font-semibold">
            Formats and appearance
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Date format"
              value={values.dateFormat}
              onChange={(event) => updateField('dateFormat', event.target.value)}
              options={dateFormatOptions}
              error={errors.dateFormat ?? null}
              hint="How calendar dates are displayed."
              disabled={readOnly}
            />
            <Select
              label="Number format"
              value={values.numberFormat}
              onChange={(event) => updateField('numberFormat', event.target.value)}
              options={numberFormatOptions}
              error={errors.numberFormat ?? null}
              hint="Grouping and decimal separators for amounts."
              disabled={readOnly}
            />
            <Select
              label="Theme"
              value={values.theme}
              onChange={(event) => updateField('theme', event.target.value)}
              options={themeOptions}
              error={errors.theme ?? null}
              hint="Applies immediately; saved with your settings."
              disabled={readOnly}
            />
            <Select
              label="Default account"
              value={values.defaultAccountId}
              onChange={(event) => updateField('defaultAccountId', event.target.value)}
              options={accountOptions}
              error={errors.defaultAccountId ?? null}
              hint="Pre-selected on new entries. Choose None to clear it."
              disabled={readOnly}
            />
          </div>
        </section>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          loading={submitting}
          disabled={readOnly || !dirty}
        >
          Save settings
        </Button>
        {!readOnly && dirty ? (
          <p className="text-sm text-slate-600 dark:text-slate-400">You have unsaved changes.</p>
        ) : null}
      </div>

      <Alert variant="info" title="About free text in your records">
        Payee, notes and tags are free text for your own records. Seer is not a password manager
        or document store, so keep passwords, recovery codes, PINs, identity documents and other
        secrets out of them.
      </Alert>
    </form>
  );
}
