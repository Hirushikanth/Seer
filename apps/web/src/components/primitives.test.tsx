import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { expectNoA11yViolations } from '../test/axe';
import { Alert } from './Alert';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { DateInput } from './DateInput';
import { FieldError } from './FieldError';
import { MoneyInput } from './MoneyInput';
import { Select } from './Select';
import { Spinner } from './Spinner';
import { EmptyState, ErrorState, LoadingState } from './States';
import { TextField } from './TextField';
import { ApiError } from '../lib/api-client';

describe('TextField', () => {
  it('associates the label and describedby hint + error, and marks aria-invalid', () => {
    render(
      <TextField
        label="Payee"
        hint="Up to 120 characters"
        error="This field is required."
        defaultValue=""
      />,
    );
    const input = screen.getByLabelText('Payee');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const describedBy = input.getAttribute('aria-describedby') ?? '';
    const ids = describedBy.split(' ');
    expect(ids).toHaveLength(2);
    expect(document.getElementById(ids[0] ?? '')).toHaveTextContent('Up to 120 characters');
    expect(document.getElementById(ids[1] ?? '')).toHaveTextContent('This field is required.');
  });

  it('omits error wiring when there is no error', () => {
    render(<TextField label="Username" autoComplete="username" />);
    const input = screen.getByLabelText('Username');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(input).toHaveAttribute('autocomplete', 'username');
  });
});

describe('FieldError', () => {
  it('renders a message with the given id and nothing otherwise', () => {
    const { rerender, container } = render(<FieldError id="e1" message="Bad value" />);
    expect(container.querySelector('#e1')).toHaveTextContent('Bad value');
    rerender(<FieldError id="e1" message={null} />);
    expect(container.querySelector('#e1')).toBeNull();
    rerender(<FieldError id="e1" message="" />);
    expect(container.querySelector('#e1')).toBeNull();
  });
});

describe('Select', () => {
  it('renders a labelled select with placeholder and options', () => {
    render(
      <Select label="Currency" placeholder="Choose a currency" error="Choose one.">
        <option value="LKR">LKR</option>
        <option value="JPY">JPY</option>
      </Select>,
    );
    const select = screen.getByLabelText('Currency');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('option', { name: 'Choose a currency' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'JPY' })).toBeInTheDocument();
    const errorId = (select.getAttribute('aria-describedby') ?? '').split(' ').pop() ?? '';
    expect(document.getElementById(errorId)).toHaveTextContent('Choose one.');
  });
});

describe('Checkbox', () => {
  it('toggles via its label and wires the error message', () => {
    const onChange = vi.fn();
    render(
      <Checkbox
        label="I am 18 or older"
        hint="You must be 18 or over to use Seer."
        error="You must confirm that you are 18 or over."
        onChange={onChange}
      />,
    );
    const checkbox = screen.getByRole('checkbox', { name: /18 or older/i });
    fireEvent.click(screen.getByText('I am 18 or older'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(checkbox).toHaveAttribute('aria-invalid', 'true');
    const ids = (checkbox.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids).toHaveLength(2);
    expect(document.getElementById(ids[1] ?? '')).toHaveTextContent(
      'You must confirm that you are 18 or over.',
    );
  });
});

describe('Button', () => {
  it('defaults to type=button and calls onClick', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('shows a busy state and prevents clicks while loading', () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Saving
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Saving' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('Spinner and state blocks', () => {
  it('announces a spinner label and stays silent when decorative', () => {
    const { rerender } = render(<Spinner label="Loading accounts" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading accounts');
    rerender(<Spinner label="" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('renders loading, empty and error states', () => {
    render(
      <main>
        <h1>States</h1>
        <LoadingState label="Loading…" />
        <EmptyState title="No accounts yet" description="Add your first account." action={<Button>Add account</Button>} />
        <ErrorState
          error={new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'Boom', requestId: 'req-1' })}
          onRetry={() => undefined}
        />
      </main>,
    );
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No accounts yet' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    expect(screen.getByText('Reference: req-1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('uses Retry-After text for 429 errors', () => {
    render(
      <ErrorState
        error={new ApiError({ status: 429, code: 'RATE_LIMITED', message: 'Too many requests.', retryAfterSeconds: 30 })}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Too many requests. Try again in 30 seconds.');
  });
});

describe('Alert', () => {
  it('uses assertive roles for error and warning and polite roles otherwise', () => {
    const { rerender } = render(<Alert variant="error" title="Error">Nope</Alert>);
    expect(screen.getByRole('alert')).toHaveTextContent('Nope');
    rerender(<Alert variant="warning">Careful</Alert>);
    expect(screen.getByRole('alert')).toHaveTextContent('Careful');
    rerender(<Alert variant="success">Saved</Alert>);
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    rerender(<Alert variant="info">Note</Alert>);
    expect(screen.getByRole('status')).toHaveTextContent('Note');
  });
});

function MoneyHarness({
  decimalPlaces,
  currency,
  mode,
  serverError,
}: {
  readonly decimalPlaces: number;
  readonly currency?: string;
  readonly mode?: 'SIGNED' | 'POSITIVE' | 'NON_NEGATIVE';
  readonly serverError?: string | null;
}) {
  const [value, setValue] = useState('');
  return (
    <div>
      <MoneyInput
        label="Amount"
        value={value}
        onValueChange={setValue}
        decimalPlaces={decimalPlaces}
        {...(currency === undefined ? {} : { currency })}
        {...(mode === undefined ? {} : { mode })}
        error={serverError ?? null}
      />
      <output data-testid="raw">{value}</output>
    </div>
  );
}

describe('MoneyInput', () => {
  it('keeps the raw string and shows currency decimal place hints', () => {
    render(<MoneyHarness decimalPlaces={2} currency="LKR" />);
    const input = screen.getByLabelText('Amount');
    expect(input).toHaveAttribute('inputmode', 'decimal');
    expect(input).toHaveAccessibleDescription('LKR · 2 decimal places');
    fireEvent.change(input, { target: { value: '0012.50' } });
    expect(screen.getByTestId('raw')).toHaveTextContent('0012.50');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/no exponent, spaces or leading plus/i)).toBeInTheDocument();
  });

  it('validates live with API-mirrored messages', () => {
    const { rerender } = render(<MoneyHarness decimalPlaces={2} currency="LKR" />);
    const input = screen.getByLabelText('Amount');
    fireEvent.change(input, { target: { value: '12.345' } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const errorId = (input.getAttribute('aria-describedby') ?? '').split(' ')[1] ?? '';
    expect(document.getElementById(errorId)).toHaveTextContent('LKR allows 2 decimal places.');
    fireEvent.change(input, { target: { value: '12.34' } });
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText('LKR allows 2 decimal places.')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '0' } });
    expect(screen.getByText('Amount must be greater than zero.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '-5' } });
    expect(screen.getByText('Amount must be greater than zero.')).toBeInTheDocument();

    rerender(<MoneyHarness decimalPlaces={2} currency="LKR" mode="NON_NEGATIVE" />);
    const nonNegative = screen.getByLabelText('Amount');
    fireEvent.change(nonNegative, { target: { value: '-0.01' } });
    expect(screen.getByText('Amount must not be negative.')).toBeInTheDocument();
    fireEvent.change(nonNegative, { target: { value: '0' } });
    expect(nonNegative).not.toHaveAttribute('aria-invalid');

    rerender(<MoneyHarness decimalPlaces={2} currency="LKR" mode="SIGNED" />);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '-12.5' } });
    expect(screen.getByLabelText('Amount')).not.toHaveAttribute('aria-invalid');
  });

  it('enforces zero-decimal currencies such as JPY', () => {
    render(<MoneyHarness decimalPlaces={0} currency="JPY" />);
    const input = screen.getByLabelText('Amount');
    expect(input).toHaveAccessibleDescription('JPY · 0 decimal places');
    fireEvent.change(input, { target: { value: '12.5' } });
    expect(screen.getByText('JPY allows 0 decimal places.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '1250' } });
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('shows the required message after blur on an empty field only', () => {
    render(<MoneyHarness decimalPlaces={2} currency="LKR" />);
    const input = screen.getByLabelText('Amount');
    expect(input).not.toHaveAttribute('aria-invalid');
    fireEvent.blur(input);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('This field is required.')).toBeInTheDocument();
  });

  it('lets a server error take precedence over local validation', () => {
    render(
      <MoneyHarness decimalPlaces={2} currency="LKR" serverError="Insufficient balance." />,
    );
    const input = screen.getByLabelText('Amount');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(input, { target: { value: '12.34' } });
    expect(screen.getByText('Insufficient balance.')).toBeInTheDocument();
  });
});

function DateHarness({
  minDate,
  maxDate,
}: {
  readonly minDate?: string;
  readonly maxDate?: string;
}) {
  const [value, setValue] = useState('');
  return (
    <div>
      <DateInput
        label="Date"
        value={value}
        onValueChange={setValue}
        {...(minDate === undefined ? {} : { minDate })}
        {...(maxDate === undefined ? {} : { maxDate })}
      />
      <output data-testid="raw">{value}</output>
    </div>
  );
}

describe('DateInput', () => {
  it('accepts a real calendar date including a leap day', () => {
    render(<DateHarness />);
    const input = screen.getByLabelText('Date');
    expect(input).toHaveAttribute('placeholder', 'YYYY-MM-DD');
    fireEvent.change(input, { target: { value: '2024-02-29' } });
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(screen.getByTestId('raw')).toHaveTextContent('2024-02-29');
  });

  it('rejects wrong shapes and impossible dates', () => {
    render(<DateHarness />);
    const input = screen.getByLabelText('Date');
    fireEvent.change(input, { target: { value: '29/02/2026' } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter a date as YYYY-MM-DD.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '2025-02-29' } });
    expect(screen.getByText('Enter a real calendar date.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '2026-02-28' } });
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('enforces min and max bounds', () => {
    render(<DateHarness minDate="2000-01-01" maxDate="2026-12-31" />);
    const input = screen.getByLabelText('Date');
    fireEvent.change(input, { target: { value: '1999-12-31' } });
    expect(screen.getByText('Date must be between 2000-01-01 and 2026-12-31.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '2027-01-01' } });
    expect(screen.getByText('Date must be between 2000-01-01 and 2026-12-31.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '2026-12-31' } });
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('requires a value after blur', () => {
    render(<DateHarness />);
    const input = screen.getByLabelText('Date');
    fireEvent.blur(input);
    expect(screen.getByText('This field is required.')).toBeInTheDocument();
  });
});

describe('primitives accessibility smoke', () => {
  it('has no axe violations for a representative form', async () => {
    const { container } = render(
      <main>
        <h1>Form primitives</h1>
        <form>
          <TextField label="Payee" hint="Optional" />
          <MoneyInput label="Amount" value="" onValueChange={() => undefined} decimalPlaces={2} currency="LKR" />
          <DateInput label="Date" value="2026-12-28" onValueChange={() => undefined} />
          <Select label="Account" placeholder="Choose an account" options={[{ value: 'a', label: 'Cash' }]} />
          <Checkbox label="Cleared" />
          <Alert variant="info">Info</Alert>
          <Button type="submit">Save</Button>
        </form>
      </main>,
    );
    await expectNoA11yViolations(container);
  });
});
