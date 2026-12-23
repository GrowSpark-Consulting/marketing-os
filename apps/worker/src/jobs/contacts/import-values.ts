/**
 * One file row → the values to import (Week 2 plan day 12; D19, D24). Pure: no database.
 *
 * - Phones: E.164 in the business's country; a number written with its country code but no `+`
 *   (919840011111) is tried with one. Several in one cell (`98400 11111 / 98400 22222`): the first
 *   valid one is imported and the rest noted (`extra_phone_ignored`).
 * - Emails: trimmed, lower-cased, checked like the contact form; several in one cell as for phones.
 * - Name: the full-name column, else first + last name. Any script is kept as written (NFC).
 * - Tags: comma or semicolon separated, 50 characters each, at most 19 (the import tag is the 20th).
 * - Lead status: synonyms (won → customer, follow up → contacted, …); unknown → noted, kept New.
 * - Customer value: "₹1,50,000.50", "Rs. 1500", "1500 INR" → minor units in the business currency;
 *   kept only for customers (a customer with no value gets 0, D19).
 * - Custom fields: number ("1,500"), date (workbook dates, Excel serials, 2026-12-19, 19/12/2026 day
 *   first, 19 Dec 2026), single choice by label (any case), text up to 500.
 * Values that do not fit are left out and noted; a row with neither a valid phone nor email fails.
 */
import {
  CONTACT_LIMITS,
  emailSchema,
  type ContactImportRowIssue,
  type ImportFieldId,
  type LeadStatus,
} from '@marketing-os/contracts';
import { checkCustomValue, normalizePhone } from '@marketing-os/core';
import { cellToText, type Cell } from './import-file.js';
import type { CustomFieldInfo } from './import-mapping.js';

export interface RowIssue {
  column: string | null;
  value: string | null;
  code: ContactImportRowIssue;
}

export interface ImportRecord {
  rowNumber: number;
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  tags: string[];
  /** null: not in the file (a new contact is New). */
  leadStatus: LeadStatus | null;
  customerValueMinor: number | null;
  custom: Record<string, string | number>;
  issues: RowIssue[];
  /** No valid phone or email: not imported. */
  failed: boolean;
}

export interface RowContext {
  country: string;
  currency: string;
  /** Digits of the currency's minor unit (INR 2). */
  currencyDigits: number;
  fields: ReadonlyMap<string, CustomFieldInfo>;
  /** Column index → mapped field, header (for notes). */
  plan: readonly { column: number; field: ImportFieldId; header: string }[];
}

const LEAD_STATUS_WORDS: ReadonlyMap<string, LeadStatus> = new Map([
  ...[
    'new',
    'fresh',
    'open',
    'lead',
    'new lead',
    'enquiry',
    'inquiry',
    'not contacted',
    'pending',
  ].map((word) => [word, 'new'] as const),
  ...[
    'contacted',
    'follow up',
    'followup',
    'follow-up',
    'in progress',
    'called',
    'interested',
    'warm',
    'hot',
    'qualified',
    'negotiation',
    'proposal sent',
    'quoted',
    'demo',
    'meeting',
    'working',
  ].map((word) => [word, 'contacted'] as const),
  ...[
    'customer',
    'won',
    'closed won',
    'converted',
    'client',
    'paid',
    'sold',
    'purchased',
    'booked',
    'success',
    'active customer',
  ].map((word) => [word, 'customer'] as const),
  ...[
    'lost',
    'closed lost',
    'dead',
    'not interested',
    'junk',
    'cold',
    'rejected',
    'dropped',
    'invalid',
    'spam',
    'closed',
    'no response',
  ].map((word) => [word, 'lost'] as const),
]);

export function leadStatusOf(text: string): LeadStatus | null {
  const key = text.toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return LEAD_STATUS_WORDS.get(key) ?? LEAD_STATUS_WORDS.get(key.replace(/-/g, ' ')) ?? null;
}

/** A phone as E.164, also when written with its country code but no `+`. */
export function importPhone(raw: string, country: string): string | null {
  const text = raw.trim();
  if (text === '') return null;
  const direct = normalizePhone(text, country);
  if (direct !== null) return direct;
  const digits = text.replace(/\D/g, '');
  if (!text.startsWith('+') && digits.length >= 11 && digits.length <= 15) {
    return normalizePhone(`+${digits}`, country);
  }
  return null;
}

/** An amount in major units → minor units (no sign, at most the currency's decimals). */
export function amountToMinor(raw: string, digits: number): number | null {
  const text = raw
    .replace(/₹|rs\.?|inr|\$|usd|aed|eur|€|£|gbp|\/-/gi, '')
    .replace(/[,\s]/g, '')
    .trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole = '0', fraction = ''] = text.split('.');
  if (fraction.length > digits) return null;
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0') || '0');
  return Number.isSafeInteger(minor) ? minor : null;
}

/** A number written with thousands separators ("1,500", "1,50,000.5", "-20"). */
export function numberOf(raw: string): number | null {
  const text = raw.replace(/[,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function validDay(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** A calendar day `YYYY-MM-DD` from a cell (day first for 19/12/2026, as written in India). */
export function dateOf(cell: Cell | undefined): string | null {
  if (cell instanceof Date) {
    if (Number.isNaN(cell.getTime())) return null;
    return validDay(cell.getUTCFullYear(), cell.getUTCMonth() + 1, cell.getUTCDate());
  }
  const text = cellToText(cell).trim();
  if (text === '') return null;
  // An Excel serial day stored as a number (1900 system).
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    if (serial > 20_000 && serial < 80_000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
      return validDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(text);
  if (m !== null) return validDay(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (m !== null) return validDay(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})[\s-]([a-z]{3,9})[,\s-]+(\d{4})$/i.exec(text);
  if (m !== null) {
    const month =
      MONTHS[(m[2] ?? '').slice(0, 4).toLowerCase()] ??
      MONTHS[(m[2] ?? '').slice(0, 3).toLowerCase()];
    return month === undefined ? null : validDay(Number(m[3]), month, Number(m[1]));
  }
  m = /^([a-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/i.exec(text);
  if (m !== null) {
    const month = MONTHS[(m[1] ?? '').slice(0, 3).toLowerCase()];
    return month === undefined ? null : validDay(Number(m[3]), month, Number(m[2]));
  }
  return null;
}

const SPLIT_PHONES = /\s*(?:[,;/|\n]|\bor\b)\s*/i;
const SPLIT_EMAILS = /[\s,;/|]+/;

const clean = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();
const noteValue = (text: string) => (text.length > 200 ? `${text.slice(0, 199)}…` : text);

export function convertRow(
  rowNumber: number,
  cells: readonly Cell[],
  ctx: RowContext,
): ImportRecord {
  const record: ImportRecord = {
    rowNumber,
    name: null,
    phone: null,
    email: null,
    city: null,
    tags: [],
    leadStatus: null,
    customerValueMinor: null,
    custom: {},
    issues: [],
    failed: false,
  };
  const note = (header: string | null, value: string | null, code: ContactImportRowIssue) =>
    record.issues.push({ column: header, value: value === null ? null : noteValue(value), code });
  let firstName: string | null = null;
  let lastName: string | null = null;
  let amountText: { header: string; text: string } | null = null;

  for (const { column, field, header } of ctx.plan) {
    const cell = cells[column];
    const raw = clean(cellToText(cell));
    if (raw === '') continue;
    switch (field) {
      case 'name':
      case 'firstName':
      case 'lastName':
      case 'city': {
        const max = field === 'city' ? CONTACT_LIMITS.cityMax : CONTACT_LIMITS.nameMax;
        if (raw.length > max) {
          note(header, raw, 'too_long');
          break;
        }
        if (field === 'name') record.name = raw;
        else if (field === 'firstName') firstName = raw;
        else if (field === 'lastName') lastName = raw;
        else record.city = raw;
        break;
      }
      case 'phone': {
        const parts = cellToText(cell)
          .split(SPLIT_PHONES)
          .map((part) => part.trim())
          .filter((part) => part !== '');
        const valid = parts.map((part) => importPhone(part, ctx.country));
        const first = valid.findIndex((value) => value !== null);
        if (first === -1) {
          note(header, raw, 'invalid_phone');
          break;
        }
        record.phone = valid[first] ?? null;
        if (parts.length > 1) note(header, raw, 'extra_phone_ignored');
        break;
      }
      case 'email': {
        const parts = raw.split(SPLIT_EMAILS).filter((part) => part !== '');
        const valid = parts.map((part) => {
          const parsed = emailSchema.safeParse(part.toLowerCase());
          return parsed.success ? parsed.data : null;
        });
        const first = valid.findIndex((value) => value !== null);
        if (first === -1) {
          note(header, raw, 'invalid_email');
          break;
        }
        record.email = valid[first] ?? null;
        if (parts.length > 1) note(header, raw, 'extra_email_ignored');
        break;
      }
      case 'tags': {
        const seen = new Set(record.tags.map((tag) => tag.toLowerCase()));
        for (const part of raw.split(/[,;]/)) {
          const tag = part.trim();
          if (tag === '' || seen.has(tag.toLowerCase())) continue;
          if (tag.length > CONTACT_LIMITS.tagMax) {
            note(header, tag, 'too_long');
            continue;
          }
          if (record.tags.length >= CONTACT_LIMITS.tagsPerContact - 1) {
            note(header, raw, 'too_many_tags');
            break;
          }
          seen.add(tag.toLowerCase());
          record.tags.push(tag);
        }
        break;
      }
      case 'leadStatus': {
        const status = leadStatusOf(raw);
        if (status === null) note(header, raw, 'unknown_lead_status');
        else record.leadStatus = status;
        break;
      }
      case 'customerValue':
        amountText = { header, text: raw };
        break;
      default: {
        const custom = ctx.fields.get(fieldIdOf(field));
        if (custom === undefined) break;
        let value: string | number | null = null;
        let failCode: ContactImportRowIssue = 'too_long';
        switch (custom.type) {
          case 'text':
            value = raw;
            break;
          case 'number':
            value = numberOf(raw);
            failCode = 'invalid_number';
            break;
          case 'date':
            value = dateOf(cell);
            failCode = 'invalid_date';
            break;
          case 'single_choice':
            value =
              custom.choices.find((choice) => choice.label.toLowerCase() === raw.toLowerCase())
                ?.id ?? null;
            failCode = 'unknown_choice';
            break;
        }
        const checked = value === null ? null : checkCustomValue(custom, value);
        if (checked === null || !checked.ok) {
          note(header, raw, failCode);
          break;
        }
        if (checked.value !== null) record.custom[custom.id] = checked.value;
      }
    }
  }

  if (record.name === null && (firstName !== null || lastName !== null)) {
    const joined = [firstName, lastName].filter((part) => part !== null).join(' ');
    record.name = joined.slice(0, CONTACT_LIMITS.nameMax);
  }
  if (amountText !== null) {
    const minor = amountToMinor(amountText.text, ctx.currencyDigits);
    if (minor === null) note(amountText.header, amountText.text, 'invalid_amount');
    else if (record.leadStatus === 'customer') record.customerValueMinor = minor;
  }
  if (record.leadStatus === 'customer' && record.customerValueMinor === null) {
    record.customerValueMinor = 0;
  }
  if (record.phone === null && record.email === null) {
    record.failed = true;
    record.issues.push({ column: null, value: null, code: 'no_identifier' });
  }
  return record;
}

function fieldIdOf(field: ImportFieldId): string {
  return field.startsWith('custom:') ? field.slice('custom:'.length) : field;
}
