/**
 * Reads an uploaded contact import file (Week 2 plan day 12; D19, D24): CSV or XLSX, first sheet.
 *
 * - The real type comes from the first bytes, never the extension: a zip with xl/workbook.xml is a
 *   workbook; an OLE container is an encrypted workbook (`password_protected`) or an old .xls
 *   (`wrong_type`); known binary formats (PDF, images, …) are `wrong_type`; anything else must decode
 *   as text. A declared CSV that is really a workbook (or the other way round) is `wrong_type`.
 * - Workbooks pass the zip-bomb guard (zip-check.ts, XLSX_LIMITS) before read-excel-file sees them.
 *   Formula cells give their cached value; nothing is ever evaluated.
 * - CSV encodings: UTF-8 (with or without BOM), UTF-16 LE/BE (with or without BOM), else
 *   Windows-1252 (Excel "Save as CSV" on Windows). Delimiter: comma, semicolon or tab, detected
 *   from the first lines (Excel's `sep=;` line is honoured). Quoted newlines are kept in the cell.
 * - Row cap: at most CONTACT_IMPORT_MAX_ROWS data rows (`too_many_rows`), checked while parsing so a
 *   file of millions of tiny rows is never held whole.
 */
import {
  CONTACT_IMPORT_MAX_ROWS,
  type CSV_DELIMITERS,
  type CSV_ENCODINGS,
} from '@marketing-os/contracts';
import { parse } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/node';
import { checkZip, readZipEntry, ZipCheckError, type ZipLimits } from '../zip-check.js';

export type Cell = string | number | boolean | Date | null;
export type CsvEncoding = (typeof CSV_ENCODINGS)[number];
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

export type ImportReadFailure =
  'wrong_type' | 'empty_file' | 'too_many_rows' | 'unreadable' | 'password_protected';

export interface SheetRead {
  ok: true;
  format: 'csv' | 'xlsx';
  rows: Cell[][];
  sheetName: string | null;
  csv: { encoding: CsvEncoding; delimiter: CsvDelimiter } | null;
}

export type ImportFileRead = SheetRead | { ok: false; reason: ImportReadFailure };

/** The header may sit below up to 10 title rows: rows read at most. */
export const MAX_SHEET_ROWS = CONTACT_IMPORT_MAX_ROWS + 11;

/** Zip-bomb limits for a workbook (the upload itself is at most 20 MB). */
export const XLSX_LIMITS: ZipLimits = Object.freeze({
  maxEntries: 2_000,
  maxEntryBytes: 150 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
});

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const BINARY_MAGICS: readonly (readonly number[])[] = [
  [0x25, 0x50, 0x44, 0x46], // %PDF
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF8
  [0x52, 0x49, 0x46, 0x46], // RIFF (WebP, WAV, AVI)
  [0x1f, 0x8b], // gzip
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x4d, 0x5a], // MZ (Windows executable)
  [0x52, 0x61, 0x72, 0x21], // Rar!
  [0x37, 0x7a, 0xbc, 0xaf], // 7z
];

function startsWith(bytes: Uint8Array, magic: readonly number[]): boolean {
  return bytes.length >= magic.length && magic.every((byte, index) => bytes[index] === byte);
}

/** "EncryptionInfo" as UTF-16LE: the stream name of an encrypted Office file. */
const ENCRYPTION_INFO = Buffer.from('EncryptionInfo', 'utf16le');

export async function readImportFile(
  bytes: Uint8Array,
  declaredContentType: string,
): Promise<ImportFileRead> {
  if (bytes.length === 0) return { ok: false, reason: 'empty_file' };
  const declaredXlsx = declaredContentType === XLSX_TYPE;
  if (startsWith(bytes, OLE_MAGIC)) {
    const encrypted = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(
      ENCRYPTION_INFO,
    );
    return { ok: false, reason: encrypted && declaredXlsx ? 'password_protected' : 'wrong_type' };
  }
  if (startsWith(bytes, ZIP_MAGIC)) {
    if (!declaredXlsx) return { ok: false, reason: 'wrong_type' };
    return readXlsx(bytes);
  }
  if (declaredXlsx) return { ok: false, reason: 'wrong_type' };
  if (BINARY_MAGICS.some((magic) => startsWith(bytes, magic))) {
    return { ok: false, reason: 'wrong_type' };
  }
  return readCsv(bytes);
}

// ---- XLSX ------------------------------------------------------------------------------------------------

function xmlText(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

async function readXlsx(bytes: Uint8Array): Promise<ImportFileRead> {
  let names: Set<string>;
  try {
    names = checkZip(bytes, XLSX_LIMITS);
  } catch (error) {
    if (error instanceof ZipCheckError) return { ok: false, reason: 'unreadable' };
    throw error;
  }
  if (!names.has('xl/workbook.xml')) return { ok: false, reason: 'wrong_type' };
  const workbook = readZipEntry(bytes, 'xl/workbook.xml');
  const sheetMatch =
    workbook === null
      ? null
      : /<(?:\w+:)?sheet\b[^>]*\bname="([^"]*)"/.exec(new TextDecoder().decode(workbook));
  const sheetName = sheetMatch?.[1] === undefined ? null : xmlText(sheetMatch[1]);
  let data: Cell[][];
  try {
    // The first sheet; formula cells give their cached value (never evaluated). Large numbers stay
    // exact as text (a 12-digit phone stored as a number), see cellToText.
    data = await readSheet<string>(Buffer.from(bytes), 1, {
      worker: false,
      parseNumber: (text: string) => text,
    });
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const rows = trimRows(data);
  if (rows.length === 0) return { ok: false, reason: 'empty_file' };
  if (rows.length > MAX_SHEET_ROWS) return { ok: false, reason: 'too_many_rows' };
  return { ok: true, format: 'xlsx', rows, sheetName, csv: null };
}

// ---- CSV -------------------------------------------------------------------------------------------------

/** Decodes the text: BOM first, then UTF-16 by its zero bytes, then strict UTF-8, else Windows-1252. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: CsvEncoding } | null {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) {
    return decodeAs(bytes.subarray(3), 'utf-8');
  }
  if (startsWith(bytes, [0xff, 0xfe])) return decodeAs(bytes.subarray(2), 'utf-16le');
  if (startsWith(bytes, [0xfe, 0xff])) return decodeAs(bytes.subarray(2), 'utf-16be');
  const head = bytes.subarray(0, 4096);
  let evenZeros = 0;
  let oddZeros = 0;
  head.forEach((byte, index) => {
    if (byte !== 0) return;
    if (index % 2 === 0) evenZeros += 1;
    else oddZeros += 1;
  });
  const pairs = Math.floor(head.length / 2);
  if (pairs > 0 && oddZeros > pairs * 0.3 && evenZeros < pairs * 0.05) {
    return decodeAs(bytes, 'utf-16le');
  }
  if (pairs > 0 && evenZeros > pairs * 0.3 && oddZeros < pairs * 0.05) {
    return decodeAs(bytes, 'utf-16be');
  }
  if (evenZeros + oddZeros > 0) return null;
  return decodeAs(bytes, 'utf-8') ?? decodeAs(bytes, 'windows-1252');
}

function decodeAs(
  bytes: Uint8Array,
  encoding: CsvEncoding,
): { text: string; encoding: CsvEncoding } | null {
  try {
    const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
    return { text, encoding };
  } catch {
    return null;
  }
}

/** Strips quoted parts, so delimiters inside quotes are not counted. */
function unquoted(line: string): string {
  return line.replace(/"(?:[^"]|"")*"/g, '');
}

/** The delimiter used most consistently on the first lines; comma when the file has one column. */
export function detectDelimiter(text: string): CsvDelimiter {
  const lines = text
    .split(/\r?\n/)
    .slice(0, 30)
    .map(unquoted)
    .filter((line) => line.trim() !== '');
  let best: CsvDelimiter = ',';
  let bestScore = 0;
  for (const delimiter of [',', ';', '\t'] as const) {
    const counts = lines.map((line) => line.split(delimiter).length - 1);
    const withIt = counts.filter((count) => count > 0);
    if (withIt.length === 0) continue;
    const frequency = new Map<number, number>();
    for (const count of withIt) frequency.set(count, (frequency.get(count) ?? 0) + 1);
    const modeHits = Math.max(...frequency.values());
    // Lines that have it, weighted by how consistent the count is.
    const score = withIt.length + modeHits * 2;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

function readCsv(bytes: Uint8Array): ImportFileRead {
  const decoded = decodeText(bytes);
  if (decoded === null) return { ok: false, reason: 'unreadable' };
  let text = decoded.text.replace(/^\uFEFF/, '');
  // Text files hold no control characters other than tab and line breaks: else it is not a CSV.
  const sample = text.slice(0, 8192);
  let controls = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) controls += 1;
  }
  if (controls > Math.max(2, sample.length * 0.01)) return { ok: false, reason: 'wrong_type' };

  let delimiter: CsvDelimiter;
  const sep = /^"?sep=(.)"?\r?\n/i.exec(text);
  if (sep !== null && [',', ';', '\t'].includes(sep[1] ?? '')) {
    delimiter = sep[1] as CsvDelimiter;
    text = text.slice(sep[0].length);
  } else {
    delimiter = detectDelimiter(text);
  }

  let records: string[][];
  try {
    const parsed: unknown = parse(text, {
      delimiter,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: false,
      // One more than allowed: enough to know the file is too long without reading it all.
      to: MAX_SHEET_ROWS + 1,
    });
    records = parsed as string[][];
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const rows = trimRows(records);
  if (rows.length === 0) return { ok: false, reason: 'empty_file' };
  if (records.length > MAX_SHEET_ROWS) return { ok: false, reason: 'too_many_rows' };
  return {
    ok: true,
    format: 'csv',
    rows,
    sheetName: null,
    csv: { encoding: decoded.encoding, delimiter },
  };
}

// ---- Cells -----------------------------------------------------------------------------------------------

export function isEmptyCell(cell: Cell | undefined): boolean {
  return cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');
}

/** Drops trailing empty rows (blank lines at the end of a CSV, formatted empty rows in Excel). */
function trimRows(rows: Cell[][]): Cell[][] {
  let end = rows.length;
  while (end > 0 && (rows[end - 1] ?? []).every(isEmptyCell)) end -= 1;
  return rows.slice(0, end);
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A workbook date as YYYY-MM-DD (with HH:mm when it has a time). Excel dates carry no timezone. */
export function dateText(date: Date): string {
  const day = `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return date.getUTCHours() === 0 && date.getUTCMinutes() === 0
    ? day
    : `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

/** A cell as the text the user sees (numbers without exponent where exact). */
export function cellToText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? '' : dateText(cell);
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (typeof cell === 'number') {
    return Number.isInteger(cell) && Math.abs(cell) < 1e21 ? cell.toFixed(0) : String(cell);
  }
  // Numbers read as their stored text: write `9.84E+9`-style text out in full when exact.
  if (/^-?\d+(\.\d+)?[eE][+]?\d+$/.test(cell.trim())) {
    const value = Number(cell);
    if (Number.isSafeInteger(value)) return value.toFixed(0);
  }
  return cell;
}
