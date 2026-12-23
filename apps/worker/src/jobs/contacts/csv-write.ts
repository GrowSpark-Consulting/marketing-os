/**
 * CSV files we write (import error reports, exports; D19, D24): UTF-8 with a BOM so Excel shows
 * Indian scripts correctly, CRLF line ends, RFC 4180 quoting, and every cell passed through the
 * contract's formula-injection rule (neutraliseCsvCell: a leading apostrophe on = + - @ tab CR, except
 * plain numbers and E.164 phones).
 */
import { neutraliseCsvCell } from '@marketing-os/contracts';

export function csvCell(value: string): string {
  const safe = neutraliseCsvCell(value);
  return /[",\r\n]/.test(safe) || /^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvLine(cells: readonly string[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

/** Builds a CSV in parts (an export of 100,000 rows is joined once at the end). */
export class CsvBuilder {
  private readonly parts: string[] = ['\uFEFF'];

  row(cells: readonly string[]): this {
    this.parts.push(csvLine(cells));
    return this;
  }

  toBytes(): Uint8Array {
    return new TextEncoder().encode(this.parts.join(''));
  }
}
