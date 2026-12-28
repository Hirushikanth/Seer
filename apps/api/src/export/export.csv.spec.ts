import { sampleExportDataset } from '../../test/unit/export-fixtures.js';
import {
  DANGEROUS_PREFIXES,
  EXPORT_CSV_FILE_NAMES,
  buildExportCsvFiles,
  neutralizeFormula,
  serializeCsv,
  startsWithDangerousPrefix,
  type CsvColumn,
} from './export.csv.js';

// Minimal RFC 4180 parser for the test assertions (quoted fields, doubled quotes, CRLF/LF).
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let index = 0;
  let inQuotes = false;
  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          inQuotes = false;
          index += 1;
        }
      } else {
        field += char ?? '';
        index += 1;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      index += 1;
    } else if (char === ',') {
      row.push(field);
      field = '';
      index += 1;
    } else if (char === '\r' && text[index + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      index += 2;
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      index += 1;
    } else {
      field += char ?? '';
      index += 1;
    }
  }
  if (inQuotes) throw new Error('unterminated quoted field');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function csvByName(files: readonly { name: string; content: string }[], name: string): string[][] {
  const file = files.find((candidate) => candidate.name === name);
  if (!file) throw new Error(`missing CSV file ${name}`);
  return parseCsv(file.content);
}

describe('CSV formula neutralization', () => {
  it.each(DANGEROUS_PREFIXES)('prefixes a cell beginning with %p with a single quote', (prefix) => {
    const cell = `${prefix}danger`;
    expect(startsWithDangerousPrefix(cell)).toBe(true);
    expect(neutralizeFormula(cell)).toBe(`'${cell}`);
  });

  it('leaves safe values untouched, including non-leading dangerous characters', () => {
    const safe = [
      '',
      'plain text',
      'a=b',
      '1+2',
      'middle-minus-here',
      'user@example.com',
      'ends with =',
      ' leading space then =',
      '\nnewline is not a prefix',
    ];
    for (const value of safe) {
      expect(startsWithDangerousPrefix(value)).toBe(false);
      expect(neutralizeFormula(value)).toBe(value);
    }
  });

  it('neutralizes compound formulas and tab/carriage-return prefixes', () => {
    expect(neutralizeFormula('=1+1')).toBe("'=1+1");
    expect(neutralizeFormula('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(neutralizeFormula('-2+3')).toBe("'-2+3");
    expect(neutralizeFormula('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(neutralizeFormula('\t=SUM(A1)')).toBe("'\t=SUM(A1)");
    expect(neutralizeFormula('\r=SUM(A1)')).toBe("'\r=SUM(A1)");
  });
});

describe('CSV serializer', () => {
  interface Row {
    text: string;
    money: string;
    other: string;
  }
  const columns: readonly CsvColumn<Row>[] = [
    { key: 'text', kind: 'text', value: (row) => row.text },
    { key: 'money', kind: 'typed', value: (row) => row.money },
    { key: 'other', kind: 'text', value: (row) => row.other },
  ];

  it('neutralizes only free-text columns and keeps typed money cells exact', () => {
    const csv = serializeCsv(columns, [
      { text: '-12.00', money: '-12.00', other: '=SUM(A1)' },
      { text: 'safe', money: '+5.00', other: '' },
    ]);
    expect(csv).toBe(
      "text,money,other\r\n'-12.00,-12.00,'=SUM(A1)\r\nsafe,+5.00,\r\n",
    );
    const parsed = parseCsv(csv);
    expect(parsed).toEqual([
      ['text', 'money', 'other'],
      ["'-12.00", '-12.00', "'=SUM(A1)"],
      ['safe', '+5.00', ''],
    ]);
  });

  it('quotes commas, quotes, CR and LF and rounds trips embedded content', () => {
    const csv = serializeCsv(columns, [
      { text: 'a,b', money: '1.00', other: 'say "hi"' },
      { text: 'line1\r\nline2', money: '2.00', other: '\tlead tab' },
    ]);
    expect(csv).toContain('"a,b"');
    expect(csv).toContain('"say ""hi"""');
    expect(csv).toContain('"line1\r\nline2"');
    expect(csv).toContain("'\tlead tab");
    const parsed = parseCsv(csv);
    expect(parsed[1]).toEqual(['a,b', '1.00', 'say "hi"']);
    expect(parsed[2]).toEqual(['line1\r\nline2', '2.00', "'\tlead tab"]);
  });

  it('preserves UTF-8 and empty cells', () => {
    const csv = serializeCsv(columns, [{ text: 'Caf\u00e9 \u{1F600}', money: '', other: '' }]);
    expect(csv).toBe('text,money,other\r\nCaf\u00e9 \u{1F600},,\r\n');
    expect(parseCsv(csv)[1]).toEqual(['Caf\u00e9 \u{1F600}', '', '']);
  });
});

describe('export CSV file set', () => {
  it('produces the fixed 10-file set with headers and CRLF line endings', () => {
    const files = buildExportCsvFiles(sampleExportDataset());
    expect(files.map((file) => file.name)).toEqual([...EXPORT_CSV_FILE_NAMES]);
    expect(files.map((file) => file.name)).toEqual([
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
    ]);
    for (const file of files) {
      expect(file.content.endsWith('\r\n')).toBe(true);
      const parsed = parseCsv(file.content);
      const header = parsed[0] ?? [];
      expect(header.length).toBeGreaterThan(0);
      for (const row of parsed) {
        expect(row).toHaveLength(header.length);
      }
    }
  });

  it('neutralizes seeded dangerous free-text values while keeping money strings exact', () => {
    const files = buildExportCsvFiles(sampleExportDataset());

    const accounts = csvByName(files, 'accounts.csv');
    expect(accounts[0]).toEqual([
      'id',
      'name',
      'type',
      'currency',
      'status',
      'description',
      'withdrawalFee',
      'creditLimit',
      'dueDay',
      'openingBalanceTransactionId',
      'openingBalanceDate',
      'openingBalanceAmount',
    ]);
    const account = accounts[1] ?? [];
    expect(account[1]).toBe("'=Cash Account");
    expect(account[5]).toBe(`'-Primary cash, with "quotes"`);
    expect(account[11]).toBe('-12.00');

    const tags = csvByName(files, 'tags.csv');
    expect(tags[1]?.[1]).toBe("'@tag");
    expect(tags[1]?.[3]).toBe('true');

    const transactions = csvByName(files, 'transactions.csv');
    const tx = transactions[1] ?? [];
    expect(tx[4]).toBe("'=SUM(A1)");
    expect(tx[5]).toBe("'+cmd|calc\tand carriage\rreturn");
    expect(tx[6]).toBe('305.5');
    expect(tx[13]).toBe('55555555-5555-4555-8555-555555555555');

    const postings = csvByName(files, 'postings.csv');
    expect(postings.map((row) => row[6])).toEqual(['amount', '-12.00', '12.00']);
    expect(postings.map((row) => row[7])).toEqual(['currency', 'LKR', 'LKR']);

    const budgets = csvByName(files, 'budgets.csv');
    expect(budgets[1]).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '2025-02-01',
      '44444444-4444-4444-8444-444444444444',
      '500.00',
      'LKR',
    ]);

    const manualRates = csvByName(files, 'manual-rates.csv');
    expect(manualRates[1]?.slice(1, 6)).toEqual(['USD', 'LKR', '2025-02-01', '305.5', 'MANUAL']);
    const ratesUsed = csvByName(files, 'rates-used.csv');
    expect(ratesUsed).toHaveLength(3);
    expect(ratesUsed.map((row) => row[4])).toEqual(['rate', '300.1234', '0.003333']);

    const drafts = csvByName(files, 'drafts.csv');
    const draftData = JSON.parse(drafts[1]?.[1] ?? '{}') as Record<string, unknown>;
    expect(draftData).toEqual({
      type: 'EXPENSE',
      payee: '=Draft Payee',
      amount: '12.50',
    });

    const settings = csvByName(files, 'settings.csv');
    expect(settings[0]).toEqual(['field', 'value']);
    expect(settings.slice(1).map((row) => row[0])).toEqual([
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
    ]);
    const settingsMap = new Map(settings.slice(1).map((row) => [row[0], row[1]]));
    expect(settingsMap.get('username')).toBe('Sample_User');
    expect(JSON.parse(settingsMap.get('preferences') ?? '{}')).toEqual({
      theme: 'dark',
      dateFormat: 'YYYY-MM-DD',
    });
    expect(settingsMap.get('deletionRequestedAt')).toBe('');
  });
});
