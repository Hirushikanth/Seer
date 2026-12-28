import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import { Select } from '../../../components/Select';
import { apiErrorRequestId } from '../../../lib/api-client';
import type { ExportFormat } from '../../../lib/types';
import { exportProfileData } from './security-api';
import { securityErrorMessage } from './security-helpers';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

function triggerDownload(blob: Blob, filename: string): boolean {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  try {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

// Self-service export (POST /profile/export). Downloads a JSON document or a ZIP of CSV files
// through apiPostDownload (handles the Blob and Content-Disposition filename). Rate-limited to
// 3 per user per hour; a 429 shows the Retry-After message.
export function ExportSection() {
  const [format, setFormat] = useState<ExportFormat>('json');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const result = await exportProfileData(format);
      const started = triggerDownload(result.blob, result.filename);
      setNotice(
        started
          ? `Export download started: ${result.filename}.`
          : `Your export (${result.filename}) is ready, but this browser could not start the download.`,
      );
    } catch (caught) {
      setError(caught);
    } finally {
      setSubmitting(false);
    }
  }

  const requestId = apiErrorRequestId(error);

  return (
    <section aria-labelledby="security-export-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-export-heading" className="text-lg font-semibold">
          Export data
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Download your own data as one JSON document or as a ZIP of CSV files. Both include the
          exchange-rate rows used so estimates stay reproducible. CSV cells are protected against
          spreadsheets interpreting text as formulas. You can export up to 3 times per hour.
        </p>
      </div>

      {error !== null ? (
        <Alert variant="error" title="Could not export your data">
          <p>{securityErrorMessage(error, 'Could not export your data. Please try again.')}</p>
          {requestId !== null ? (
            <p className="mt-1 text-xs opacity-80">Reference: {requestId}</p>
          ) : null}
        </Alert>
      ) : null}
      {notice !== null ? <Alert variant="success">{notice}</Alert> : null}

      <form onSubmit={(event) => void handleSubmit(event)} noValidate aria-label="Export data" className="space-y-4">
        <Select
          label="Export format"
          name="format"
          value={format}
          onChange={(event) => setFormat(event.target.value as ExportFormat)}
          options={[
            { value: 'json', label: 'JSON (.json) — your data and exchange-rate rows used' },
            { value: 'csv', label: 'CSV files (.zip) — spreadsheet-friendly files' },
          ]}
          hint="Choose JSON for one file, or CSV for a ZIP of CSV files."
          containerClassName="max-w-xl"
        />
        <Button type="submit" loading={submitting}>
          Download my data
        </Button>
      </form>

      <Alert variant="info" title="About free text in your records">
        Payee, notes and tags are free text for your own records. Seer is not a password manager
        or document store, so keep passwords, recovery codes, PINs, identity documents and other
        secrets out of them.
      </Alert>
    </section>
  );
}
