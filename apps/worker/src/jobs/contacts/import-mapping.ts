/**
 * Header row and column mapping suggestions for a contact import (Week 2 plan day 12; D24).
 *
 * 1. Header row: the best of the first 10 non-empty rows: mostly short text cells, ideally named like
 *    a contact field; rows above it (a title, a date) are skipped.
 * 2. Header rules: names in English and common Indian usage (Name, Full name, Naam, नाम; Mobile,
 *    WhatsApp, Contact no; E-mail; City, Location; Tags; Lead status, Stage; Value, Amount), and
 *    custom fields by their label. Exact names are `high`, partial ones `medium`.
 * 3. Value rules for columns still unmapped: at least 80% of the sample are emails (or phones).
 * 4. AI (import.ts) for the columns still unmapped, when allowed; never blocks.
 * Each field is suggested for one column only (the first, surest one).
 */
import type { ImportFieldId, ImportSuggestion } from '@marketing-os/contracts';
import { emailSchema } from '@marketing-os/contracts';
import { normalizePhone } from '@marketing-os/core';
import { cellToText, isEmptyCell, type Cell } from './import-file.js';

export interface CustomFieldInfo {
  id: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'single_choice';
  choices: { id: string; label: string }[];
}

/** Column letters as Excel shows them: 0 → A, 26 → AA. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Lower case, accents and punctuation removed, single spaces. Keeps any script (Devanagari, Tamil…). */
export function headerKey(header: string): string {
  return header
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-./:#()*?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface HeaderRule {
  field: ImportFieldId;
  exact: readonly string[];
  partial?: RegExp;
}

const HEADER_RULES: readonly HeaderRule[] = [
  {
    field: 'name',
    exact: [
      'name',
      'full name',
      'fullname',
      'customer name',
      'client name',
      'contact name',
      'lead name',
      'person name',
      'contact person',
      'naam',
      'customer',
      'client',
      'नाम',
      'பெயர்',
      'పేరు',
      'ಹೆಸರು',
      'പേര്',
    ],
    partial: /\b(full name|customer name|client name|naam)\b/,
  },
  {
    field: 'firstName',
    exact: ['first name', 'firstname', 'given name', 'fname'],
    partial: /\bfirst name\b/,
  },
  {
    field: 'lastName',
    exact: ['last name', 'lastname', 'surname', 'family name', 'lname'],
    partial: /\b(last name|surname)\b/,
  },
  {
    field: 'phone',
    exact: [
      'phone',
      'mobile',
      'mobile no',
      'mobile number',
      'phone number',
      'phone no',
      'whatsapp',
      'whatsapp number',
      'whatsapp no',
      'contact',
      'contact no',
      'contact number',
      'cell',
      'tel',
      'telephone',
      'ph',
      'ph no',
      'mob',
      'mob no',
      'फोन',
      'फ़ोन',
      'मोबाइल',
      'கைபேசி',
      'ఫోన్',
    ],
    partial: /\b(phone|mobile|whats ?app|contact (no|num)|cell|tel|mob)\b/,
  },
  {
    field: 'email',
    exact: ['email', 'e mail', 'email id', 'email address', 'mail', 'mail id', 'ईमेल'],
    partial: /\be ?mail\b/,
  },
  {
    field: 'city',
    exact: ['city', 'location', 'town', 'place', 'district', 'area', 'city town', 'शहर'],
    partial: /\b(city|location|town)\b/,
  },
  {
    field: 'tags',
    exact: ['tags', 'tag', 'labels', 'label', 'groups', 'group', 'segment', 'category'],
  },
  {
    field: 'leadStatus',
    exact: ['lead status', 'status', 'stage', 'lead stage', 'pipeline stage', 'deal stage'],
    partial: /\b(lead status|lead stage)\b/,
  },
  {
    field: 'customerValue',
    exact: [
      'value',
      'customer value',
      'deal value',
      'amount',
      'revenue',
      'order value',
      'sale value',
      'sales value',
      'deal amount',
    ],
    partial: /\b(deal value|customer value|order value)\b/,
  },
];

const SOURCE_HEADERS = new Set(['source', 'lead source', 'lead from', 'channel', 'utm source']);

export interface HeaderMatch {
  field: ImportFieldId;
  confidence: 'high' | 'medium';
  reason: string;
}

/** The field a header names, by the rules and the custom field labels. */
export function matchHeader(
  header: string,
  fields: readonly CustomFieldInfo[],
): HeaderMatch | null {
  const key = headerKey(header);
  if (key === '') return null;
  const custom = fields.find((field) => headerKey(field.label) === key);
  if (custom !== undefined) {
    return {
      field: `custom:${custom.id}`,
      confidence: 'high',
      reason: `The column has the same name as your field “${custom.label}”`,
    };
  }
  for (const rule of HEADER_RULES) {
    if (rule.exact.includes(key)) {
      return {
        field: rule.field,
        confidence: 'high',
        reason: `The column is called “${header.trim()}”`,
      };
    }
  }
  if (SOURCE_HEADERS.has(key)) {
    const sourceField = fields.find((field) => /\bsource\b/.test(headerKey(field.label)));
    if (sourceField !== undefined) {
      return {
        field: `custom:${sourceField.id}`,
        confidence: 'medium',
        reason: `A lead source column: your field “${sourceField.label}” keeps it`,
      };
    }
    return null;
  }
  for (const rule of HEADER_RULES) {
    if (rule.partial?.test(key) === true) {
      return {
        field: rule.field,
        confidence: 'medium',
        reason: `The column name “${header.trim()}” looks like ${FIELD_WORDS[rule.field] ?? 'this field'}`,
      };
    }
  }
  return null;
}

const FIELD_WORDS: Partial<Record<string, string>> = {
  name: 'a name',
  firstName: 'a first name',
  lastName: 'a last name',
  phone: 'a phone number',
  email: 'an email',
  city: 'a city',
  leadStatus: 'a lead status',
  customerValue: 'an amount',
};

// ---- Header row ----------------------------------------------------------------------------------------

function looksLikeValue(text: string): boolean {
  const t = text.trim();
  if (/^[+\d][\d\s().-]{5,}$/.test(t)) return true; // a number or phone
  if (t.includes('@')) return true;
  return /^\d+([.,]\d+)?$/.test(t);
}

/**
 * The index of the header row among the first 10 non-empty rows, or null when no row looks like a
 * header (mostly short text). A row naming known fields wins.
 */
export function findHeaderRow(
  rows: readonly Cell[][],
  fields: readonly CustomFieldInfo[],
): number | null {
  let best: { index: number; score: number } | null = null;
  let seen = 0;
  for (let index = 0; index < rows.length && seen < 10; index++) {
    const row = rows[index] ?? [];
    const cells = row.filter((cell) => !isEmptyCell(cell));
    if (cells.length === 0) continue;
    seen += 1;
    const texts = cells.filter(
      (cell): cell is string =>
        typeof cell === 'string' && cell.trim().length <= 60 && !looksLikeValue(cell),
    );
    if (texts.length / cells.length < 0.6) continue;
    const known = texts.filter((text) => matchHeader(text, fields) !== null).length;
    const nextHasData = (rows[index + 1] ?? []).some((cell) => !isEmptyCell(cell));
    // A lone text cell above the table is a title, not a header, unless it names a field.
    if (cells.length === 1 && known === 0 && nextHasData) {
      const widest = Math.max(
        ...rows.slice(index + 1, index + 6).map((r) => r.filter((c) => !isEmptyCell(c)).length),
      );
      if (widest > 1) continue;
    }
    const score = known * 10 + texts.length * 2 - (cells.length - texts.length) * 3;
    if (best === null || score > best.score) best = { index, score };
  }
  return best?.index ?? null;
}

// ---- Suggestions -----------------------------------------------------------------------------------------

export interface SheetColumns {
  /** Header text per column ("Column C" when empty). */
  headers: string[];
  /** Data rows (after the header, empty rows dropped) with their 1-based row number in the file. */
  dataRows: { rowNumber: number; cells: Cell[] }[];
}

export function sheetColumns(rows: readonly Cell[][], headerIndex: number): SheetColumns {
  const header = rows[headerIndex] ?? [];
  const dataRows: SheetColumns['dataRows'] = [];
  let width = header.length;
  for (let index = headerIndex + 1; index < rows.length; index++) {
    const cells = rows[index] ?? [];
    if (cells.every(isEmptyCell)) continue;
    dataRows.push({ rowNumber: index + 1, cells });
    if (dataRows.length <= 200) width = Math.max(width, cells.length);
  }
  // Drop columns at the right that have no header and no value in the first rows.
  while (
    width > 0 &&
    isEmptyCell(header[width - 1]) &&
    dataRows.slice(0, 200).every((row) => isEmptyCell(row.cells[width - 1]))
  ) {
    width -= 1;
  }
  const headers = Array.from({ length: width }, (_, index) => {
    const text = cellToText(header[index]).replace(/\s+/g, ' ').trim();
    return text === '' ? `Column ${columnLetter(index)}` : text.slice(0, 200);
  });
  return { headers, dataRows };
}

const isEmail = (value: string) => emailSchema.safeParse(value.trim().toLowerCase()).success;

/** Rules first (header, then values); columns left null are for the AI step. */
export function suggestByRules(
  columns: SheetColumns,
  fields: readonly CustomFieldInfo[],
  country: string,
): ImportSuggestion[] {
  const suggestions: ImportSuggestion[] = columns.headers.map((_, column) => ({
    column,
    field: null,
    confidence: null,
    reason: null,
    source: 'none',
  }));
  const used = new Set<string>();
  const sample = columns.dataRows.slice(0, 20);

  // Header names: high before medium, left to right.
  const matches = columns.headers
    .map((header, column) => ({ column, match: matchHeader(header, fields) }))
    .filter((entry): entry is { column: number; match: HeaderMatch } => entry.match !== null)
    .sort((a, b) =>
      a.match.confidence === b.match.confidence
        ? a.column - b.column
        : a.match.confidence === 'high'
          ? -1
          : 1,
    );
  for (const { column, match } of matches) {
    if (used.has(match.field)) continue;
    used.add(match.field);
    suggestions[column] = {
      column,
      field: match.field,
      confidence: match.confidence,
      reason: match.reason,
      source: 'header',
    };
  }

  // Values: emails and phones.
  for (const suggestion of suggestions) {
    if (suggestion.field !== null) continue;
    const values = sample
      .map((row) => cellToText(row.cells[suggestion.column]).trim())
      .filter((value) => value !== '');
    if (values.length < 2) continue;
    const share = (test: (value: string) => boolean) => values.filter(test).length / values.length;
    if (!used.has('email') && share(isEmail) >= 0.8) {
      used.add('email');
      Object.assign(suggestion, {
        field: 'email',
        confidence: 'medium',
        reason: 'The values are email addresses',
        source: 'values',
      });
    } else if (
      !used.has('phone') &&
      share((value) => normalizePhone(value, country) !== null) >= 0.8
    ) {
      used.add('phone');
      Object.assign(suggestion, {
        field: 'phone',
        confidence: 'medium',
        reason: 'The values are phone numbers',
        source: 'values',
      });
    }
  }
  return suggestions;
}

/** Up to `count` sample values of a column (first non-empty rows). */
export function columnSamples(columns: SheetColumns, column: number, count: number): string[] {
  const out: string[] = [];
  for (const row of columns.dataRows) {
    const text = cellToText(row.cells[column]).trim();
    if (text !== '') out.push(text);
    if (out.length >= count) break;
  }
  return out;
}
