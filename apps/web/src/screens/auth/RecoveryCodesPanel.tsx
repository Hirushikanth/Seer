import { useState, type ReactNode } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';

export interface RecoveryCodesPanelProps {
  /** Exactly 10 one-time codes returned once by sign-up, sign-in (deletion cancelled) or recovery. */
  readonly codes: readonly string[];
  readonly intro?: ReactNode;
  readonly continueLabel?: string | undefined;
  readonly acknowledgementLabel?: string | undefined;
  readonly onContinue: () => void;
}

type ActionNotice = 'copied' | 'copy-failed' | 'downloaded' | 'download-failed' | null;

function downloadCodes(codes: readonly string[]): boolean {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  try {
    const body = [
      'Seer recovery codes',
      '',
      'Each code works once. Store them somewhere safe and offline.',
      'They are shown only once and cannot be recovered later.',
      '',
      ...codes,
      '',
    ].join('\n');
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'seer-recovery-codes.txt';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

async function copyCodes(codes: readonly string[]): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return false;
    await navigator.clipboard.writeText(codes.join('\n'));
    return true;
  } catch {
    return false;
  }
}

// One-time recovery code display. Codes live only in component state from the response that
// carried them; the user downloads/copies them and must tick the acknowledgement before the
// continue action is enabled.
export function RecoveryCodesPanel({
  codes,
  intro,
  continueLabel = 'Continue',
  acknowledgementLabel = 'I have stored these recovery codes somewhere safe.',
  onContinue,
}: RecoveryCodesPanelProps) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [notice, setNotice] = useState<ActionNotice>(null);

  const noticeText =
    notice === 'copied'
      ? 'Recovery codes copied to the clipboard.'
      : notice === 'copy-failed'
        ? 'Copy failed. Select the codes and copy them manually.'
        : notice === 'downloaded'
          ? 'Recovery codes download started.'
          : notice === 'download-failed'
            ? 'Download is not available in this browser. Select the codes and save them manually.'
            : '';

  return (
    <div className="space-y-4">
      <Alert variant="warning" title="These codes are shown once and stored nowhere else">
        <p>
          Save them now. Seer keeps only a hash and cannot show them again, and nobody can recover
          them for you. Each code works once; using one replaces the whole set.
        </p>
      </Alert>
      {intro !== undefined ? <div className="text-sm text-slate-700 dark:text-slate-300">{intro}</div> : null}
      <ol
        aria-label="Recovery codes"
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      >
        {codes.map((code, index) => (
          <li
            key={`${String(index)}-${code}`}
            className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-center font-mono text-sm tracking-wide text-slate-900 select-all dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {code}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void copyCodes(codes).then((ok) => setNotice(ok ? 'copied' : 'copy-failed'));
          }}
        >
          Copy codes
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setNotice(downloadCodes(codes) ? 'downloaded' : 'download-failed')}
        >
          Download codes (.txt)
        </Button>
      </div>
      <p role="status" className={noticeText === '' ? 'sr-only' : 'text-sm text-slate-700 dark:text-slate-300'}>
        {noticeText}
      </p>
      <Checkbox
        label={acknowledgementLabel}
        checked={acknowledged}
        onChange={(event) => setAcknowledged(event.target.checked)}
      />
      <Button fullWidth disabled={!acknowledged} onClick={onContinue}>
        {continueLabel}
      </Button>
    </div>
  );
}
