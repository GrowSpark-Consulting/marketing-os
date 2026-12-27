import { normalizeContactPhone } from '@marketing-os/core';
import { describe, expect, it } from 'vitest';
import { oleFile, pdfFile, xlsxEntries, xlsxFile, zipFile } from '../../test/files.js';
import {
  cellToText,
  decodeText,
  detectDelimiter,
  readImportFile,
  type SheetRead,
} from './import-file.js';
import { findHeaderRow, matchHeader, sheetColumns, suggestByRules } from './import-mapping.js';
import {
  amountToMinor,
  convertRow,
  dateOf,
  leadStatusOf,
  type RowContext,
} from './import-values.js';

const CSV = 'text/csv';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function read(bytes: Uint8Array, type = CSV): Promise<SheetRead> {
  const result = await readImportFile(bytes, type);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result;
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const bom = (bytes: Uint8Array) => new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]);
function utf16le(text: string, withBom: boolean): Uint8Array {
  const body = Buffer.from(text, 'utf16le');
  return new Uint8Array(withBom ? [0xff, 0xfe, ...body] : body);
}
function utf16be(text: string): Uint8Array {
  const le = Buffer.from(text, 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i < le.length; i += 2) {
    be[i] = le[i + 1] ?? 0;
    be[i + 1] = le[i] ?? 0;
  }
  return new Uint8Array([0xfe, 0xff, ...be]);
}

describe('CSV encodings and delimiters', () => {
  const text = 'Name,Mobile\r\nप्रिया शर्मा,98400 11111\r\nமுருகன்,+91 98400 22222\r\n';

  it('reads UTF-8 with a BOM, keeping Indian scripts', async () => {
    const sheet = await read(bom(utf8(text)));
    expect(sheet.csv).toEqual({ encoding: 'utf-8', delimiter: ',' });
    expect(sheet.rows[0]).toEqual(['Name', 'Mobile']);
    expect(sheet.rows[1]?.[0]).toBe('प्रिया शर्मा');
    expect(sheet.rows[2]?.[0]).toBe('முருகன்');
  });

  it('reads UTF-16 LE with and without a BOM, and UTF-16 BE', async () => {
    for (const bytes of [utf16le(text, true), utf16le(text, false), utf16be(text)]) {
      const sheet = await read(bytes);
      expect(sheet.rows[1]?.[0]).toBe('प्रिया शर्मा');
    }
    expect((await read(utf16be(text))).csv?.encoding).toBe('utf-16be');
  });

  it('falls back to Windows-1252 (Excel "Save as CSV")', async () => {
    const bytes = new Uint8Array([
      ...utf8('Name;City\r\nJos'),
      0xe9,
      ...utf8(';Montr'),
      0xe9,
      ...utf8('al\r\n'),
    ]);
    const sheet = await read(bytes);
    expect(sheet.csv).toEqual({ encoding: 'windows-1252', delimiter: ';' });
    expect(sheet.rows[1]).toEqual(['José', 'Montréal']);
  });

  it('detects semicolons and tabs, honours sep=, keeps quoted newlines and delimiters', async () => {
    expect(detectDelimiter('a;b;c\n1;2;3\n')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t');
    expect(detectDelimiter('"a,b";c\n"1,2";3\n')).toBe(';');
    const sheet = await read(utf8('sep=;\r\nName;Note\r\n"Asha";"line one\nline two; still"\r\n'));
    expect(sheet.rows).toEqual([
      ['Name', 'Note'],
      ['Asha', 'line one\nline two; still'],
    ]);
  });

  it('decodes nothing with stray zero bytes', () => {
    // Text with a few zero bytes in odd and even places: neither UTF-16 nor text.
    const bytes = utf8('Name,Phone\nAsha,9840011111\nRavi,9840022222\n'.repeat(4));
    bytes[10] = 0;
    bytes[31] = 0;
    expect(decodeText(bytes)).toBeNull();
  });
});

describe('real type from the first bytes', () => {
  it('refuses a PDF or PNG renamed .csv, a workbook declared as CSV and a CSV declared as XLSX', async () => {
    expect(await readImportFile(pdfFile(['x']), CSV)).toEqual({ ok: false, reason: 'wrong_type' });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    expect(await readImportFile(png, CSV)).toEqual({ ok: false, reason: 'wrong_type' });
    expect(await readImportFile(xlsxFile([['Phone']]), CSV)).toEqual({
      ok: false,
      reason: 'wrong_type',
    });
    expect(await readImportFile(utf8('Phone\n1\n'), XLSX)).toEqual({
      ok: false,
      reason: 'wrong_type',
    });
  });

  it('refuses a zip that is not a workbook (a DOCX renamed .xlsx)', async () => {
    const docx = zipFile([{ name: 'word/document.xml', data: '<w:document/>' }]);
    expect(await readImportFile(docx, XLSX)).toEqual({ ok: false, reason: 'wrong_type' });
  });

  it('calls an encrypted workbook password protected and an old .xls the wrong type', async () => {
    const encrypted = new Uint8Array([...oleFile(), ...Buffer.from('EncryptionInfo', 'utf16le')]);
    expect(await readImportFile(encrypted, XLSX)).toEqual({
      ok: false,
      reason: 'password_protected',
    });
    expect(await readImportFile(oleFile(), XLSX)).toEqual({ ok: false, reason: 'wrong_type' });
  });

  it('refuses zip bombs before parsing: a lying size, or an entry over the limit', async () => {
    const entries = xlsxEntries([['Phone'], ['9840011111']]);
    const lying = entries.map((entry) =>
      entry.name === 'xl/worksheets/sheet1.xml'
        ? { ...entry, data: `${String(entry.data)}${' '.repeat(5_000_000)}`, declaredSize: 2_000 }
        : entry,
    );
    expect(await readImportFile(zipFile(lying), XLSX)).toEqual({ ok: false, reason: 'unreadable' });
    const huge = entries.map((entry) =>
      entry.name === 'xl/worksheets/sheet1.xml'
        ? { ...entry, declaredSize: 300 * 1024 * 1024 }
        : entry,
    );
    expect(await readImportFile(zipFile(huge), XLSX)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('calls an empty file empty', async () => {
    expect(await readImportFile(new Uint8Array(), CSV)).toEqual({
      ok: false,
      reason: 'empty_file',
    });
    expect(await readImportFile(utf8('\r\n\r\n'), CSV)).toEqual({
      ok: false,
      reason: 'empty_file',
    });
  });

  it('stops at too many rows without reading the whole file', async () => {
    const big = utf8(`Phone\n${'9840011111\n'.repeat(50_020)}`);
    expect(await readImportFile(big, CSV)).toEqual({ ok: false, reason: 'too_many_rows' });
  });
});

describe('XLSX', () => {
  it('reads the first sheet: text, numbers stored as text, dates, and formula cached values only', async () => {
    const sheet = await read(
      xlsxFile(
        [
          ['Customer list December'],
          ['Name', 'Mobile', 'Joined', 'Total', 'Note'],
          [
            'Ravi Kumar',
            919840011111,
            { date: new Date(Date.UTC(2026, 11, 19)) },
            { formula: 'SUM(1,1)', cached: 2 },
            { formula: 'CONCAT("=","cmd")', cached: '=cmd|calc' },
          ],
        ],
        'Leads & Co',
      ),
      XLSX,
    );
    expect(sheet.sheetName).toBe('Leads & Co');
    const row = sheet.rows[2] ?? [];
    expect(cellToText(row[1])).toBe('919840011111');
    expect(cellToText(row[2])).toBe('2026-12-19');
    expect(cellToText(row[3])).toBe('2');
    // The cached text, as data: never evaluated (the export neutralises it on the way out).
    expect(cellToText(row[4])).toBe('=cmd|calc');
  });
});

describe('header row and suggestions', () => {
  it('skips a title row and finds the header', () => {
    const rows = [
      ['My leads'],
      [],
      ['Naam', 'Contact No', 'E-mail', 'Location'],
      ['Asha', '98400 11111', 'a@x.in', 'Chennai'],
    ];
    expect(findHeaderRow(rows, [])).toBe(2);
  });

  it('refuses a file whose first rows are only data', () => {
    expect(
      findHeaderRow(
        [
          ['9840011111', 'a@x.in'],
          ['9840022222', 'b@x.in'],
        ],
        [],
      ),
    ).toBeNull();
  });

  it('maps headers by rules (Indian usage, custom fields) and the rest by values', () => {
    const fields = [
      {
        id: '0192f000-0000-7000-8000-000000000001',
        label: 'Lead source',
        type: 'text' as const,
        choices: [],
      },
    ];
    expect(matchHeader('WhatsApp No.', fields)?.field).toBe('phone');
    expect(matchHeader('नाम', fields)?.field).toBe('name');
    expect(matchHeader('Source', fields)?.field).toBe(`custom:${fields[0]?.id ?? ''}`);
    expect(matchHeader('Lead status', fields)).toMatchObject({
      field: 'leadStatus',
      confidence: 'high',
    });
    const columns = sheetColumns(
      [
        ['Full Name', 'Mobile', 'Whatsapp', '', 'Remarks'],
        ['Asha', '9840011111', '9840011111', 'asha@x.in', 'call later'],
        ['Ravi', '9840022222', '9840022222', 'ravi@x.in', 'hot'],
      ],
      0,
    );
    expect(columns.headers).toEqual(['Full Name', 'Mobile', 'Whatsapp', 'Column D', 'Remarks']);
    const suggestions = suggestByRules(columns, fields, 'IN');
    expect(suggestions.map((s) => s.field)).toEqual(['name', 'phone', null, 'email', null]);
    expect(suggestions[3]).toMatchObject({ source: 'values', confidence: 'medium' });
    expect(suggestions[0]).toMatchObject({ source: 'header', confidence: 'high' });
  });
});

describe('values', () => {
  const ctx = (plan: RowContext['plan']): RowContext => ({
    country: 'IN',
    currency: 'INR',
    currencyDigits: 2,
    fields: new Map([
      ['f1', { id: 'f1', label: 'Birthday', type: 'date', choices: [] }],
      [
        'f2',
        { id: 'f2', label: 'Plan', type: 'single_choice', choices: [{ id: 'c1', label: 'Gold' }] },
      ],
      ['f3', { id: 'f3', label: 'Visits', type: 'number', choices: [] }],
    ]),
    plan,
  });

  it('normalises phones with or without the country code', () => {
    expect(normalizeContactPhone('98400 11111', 'IN')).toBe('+919840011111');
    expect(normalizeContactPhone('919840011111', 'IN')).toBe('+919840011111');
    expect(normalizeContactPhone('+1 415 555 2671', 'IN')).toBe('+14155552671');
    expect(normalizeContactPhone('52345 67890', 'IN')).toBeNull();
  });

  it('takes the first valid phone and email of a cell and notes the rest', () => {
    const record = convertRow(
      2,
      ['98400 11111 / 98400 22222', 'A@X.in; b@x.in'],
      ctx([
        { column: 0, field: 'phone', header: 'Mobile' },
        { column: 1, field: 'email', header: 'Email' },
      ]),
    );
    expect(record.phone).toBe('+919840011111');
    expect(record.email).toBe('a@x.in');
    expect(record.issues.map((i) => i.code)).toEqual([
      'extra_phone_ignored',
      'extra_email_ignored',
    ]);
  });

  it('joins first and last name, reads lead status synonyms, amounts, dates, choices and numbers', () => {
    const record = convertRow(
      5,
      ['Priya', 'Sharma', '9840011111', 'Won', '₹1,50,000.50', '19/12/1990', 'gold', '1,200'],
      ctx([
        { column: 0, field: 'firstName', header: 'First' },
        { column: 1, field: 'lastName', header: 'Last' },
        { column: 2, field: 'phone', header: 'Phone' },
        { column: 3, field: 'leadStatus', header: 'Status' },
        { column: 4, field: 'customerValue', header: 'Value' },
        { column: 5, field: 'custom:f1', header: 'Birthday' },
        { column: 6, field: 'custom:f2', header: 'Plan' },
        { column: 7, field: 'custom:f3', header: 'Visits' },
      ]),
    );
    expect(record).toMatchObject({
      name: 'Priya Sharma',
      leadStatus: 'customer',
      customerValueMinor: 15_000_050,
      custom: { f1: '1990-12-19', f2: 'c1', f3: 1200 },
      failed: false,
    });
  });

  it('fails a row with no valid phone or email', () => {
    const record = convertRow(
      3,
      ['Asha', 'not a phone'],
      ctx([
        { column: 0, field: 'name', header: 'Name' },
        { column: 1, field: 'phone', header: 'Phone' },
      ]),
    );
    expect(record.failed).toBe(true);
    expect(record.issues.map((i) => i.code)).toEqual(['invalid_phone', 'no_identifier']);
  });

  it('parses the helpers', () => {
    expect(leadStatusOf('Follow-up')).toBe('contacted');
    expect(leadStatusOf('Not Interested')).toBe('lost');
    expect(leadStatusOf('maybe')).toBeNull();
    expect(amountToMinor('Rs. 1,500', 2)).toBe(150_000);
    expect(amountToMinor('15.505', 2)).toBeNull();
    expect(dateOf('12 Jan 2026')).toBe('2026-01-12');
    expect(dateOf('31/02/2026')).toBeNull();
    expect(dateOf('46010')).toBe('2025-12-19');
  });
});
