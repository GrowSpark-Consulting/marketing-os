import { describe, expect, it } from 'vitest';
import {
  contactImportSchema,
  createContactImportRequestSchema,
  neutraliseCsvCell,
  startContactImportRequestSchema,
} from './contact-imports.js';
import {
  contactFiltersSchema,
  createContactRequestSchema,
  createCustomFieldRequestSchema,
  listContactsQuerySchema,
  recordConsentRequestSchema,
  setLeadStatusRequestSchema,
  updateContactRequestSchema,
} from './contacts.js';

const TAG = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1a';
const FIELD = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1b';

describe('contacts (D19)', () => {
  it('needs a phone or an email, and lower-cases the email', () => {
    expect(createContactRequestSchema.safeParse({ name: 'Ravi' }).success).toBe(false);
    expect(createContactRequestSchema.parse({ email: ' Ravi@Example.COM ' }).email).toBe(
      'ravi@example.com',
    );
    expect(createContactRequestSchema.safeParse({ phone: '+91 98400-11111' }).success).toBe(true);
    expect(createContactRequestSchema.safeParse({ phone: '=cmd()' }).success).toBe(false);
    expect(updateContactRequestSchema.safeParse({ phone: null, email: null }).success).toBe(false);
  });

  it('lead status: a customer needs a value, other statuses none', () => {
    expect(setLeadStatusRequestSchema.safeParse({ status: 'customer' }).success).toBe(false);
    expect(
      setLeadStatusRequestSchema.safeParse({
        status: 'customer',
        customerValue: { amountMinor: 0, currency: 'INR' },
      }).success,
    ).toBe(true);
    expect(
      setLeadStatusRequestSchema.safeParse({
        status: 'lost',
        customerValue: { amountMinor: 1, currency: 'INR' },
      }).success,
    ).toBe(false);
  });

  it('list query: repeatable filters read as arrays, dates in order', () => {
    const query = listContactsQuerySchema.parse({ tag: TAG, leadStatus: ['new', 'contacted'] });
    expect(query.tag).toEqual([TAG]);
    expect(query.leadStatus).toEqual(['new', 'contacted']);
    expect(query.limit).toBe(20);
    expect(
      listContactsQuerySchema.safeParse({ createdFrom: '2026-12-10', createdTo: '2026-12-01' })
        .success,
    ).toBe(false);
    expect(listContactsQuerySchema.safeParse({ q: 'a' }).success).toBe(false);
    expect(contactFiltersSchema.safeParse({ leadStatus: ['customer'], extra: 1 }).success).toBe(
      false,
    );
  });

  it('custom fields: choices only for single_choice; consent needs wording', () => {
    expect(
      createCustomFieldRequestSchema.safeParse({ label: 'Budget', type: 'number' }).success,
    ).toBe(true);
    expect(
      createCustomFieldRequestSchema.safeParse({
        label: 'Size',
        type: 'single_choice',
        choices: ['S', 's'],
      }).success,
    ).toBe(false);
    expect(
      createCustomFieldRequestSchema.safeParse({ label: 'Size', type: 'text', choices: ['S'] })
        .success,
    ).toBe(false);
    expect(
      createContactRequestSchema.safeParse({ email: 'a@b.co', customFields: { [FIELD]: 12.5 } })
        .success,
    ).toBe(true);
    expect(
      recordConsentRequestSchema.safeParse({ channel: 'whatsapp', status: 'granted', wording: '' })
        .success,
    ).toBe(false);
    expect(
      recordConsentRequestSchema.safeParse({
        channel: 'sms',
        status: 'granted',
        wording: 'Agreed on call',
      }).success,
    ).toBe(false);
  });
});

describe('contact import and export (D19)', () => {
  it('accepts CSV and XLSX up to 20 MB, not XLS', () => {
    expect(
      createContactImportRequestSchema.safeParse({
        fileName: 'leads.csv',
        contentType: 'text/csv',
        sizeBytes: 100,
      }).success,
    ).toBe(true);
    expect(
      createContactImportRequestSchema.safeParse({
        fileName: 'leads.csv',
        contentType: 'application/vnd.ms-excel',
        sizeBytes: 100,
      }).success,
    ).toBe(true);
    expect(
      createContactImportRequestSchema.safeParse({
        fileName: 'leads.xls',
        contentType: 'application/vnd.ms-excel',
        sizeBytes: 100,
      }).success,
    ).toBe(false);
  });

  it('mapping: each field once, a phone or email column, a note when consented', () => {
    const consent = { whatsapp: { basis: 'unknown' }, email: { basis: 'not_consented' } };
    expect(
      startContactImportRequestSchema.safeParse({
        mapping: [
          { column: 0, field: 'name' },
          { column: 1, field: 'phone' },
          { column: 2, field: `custom:${FIELD}` },
        ],
        consent,
      }).success,
    ).toBe(true);
    const twice = startContactImportRequestSchema.safeParse({
      mapping: [
        { column: 0, field: 'phone' },
        { column: 1, field: 'phone' },
      ],
      consent,
    });
    expect(twice.error?.issues[0]?.path).toEqual(['mapping', 1, 'field']);
    expect(
      startContactImportRequestSchema.safeParse({
        mapping: [{ column: 0, field: 'name' }],
        consent,
      }).success,
    ).toBe(false);
    expect(
      startContactImportRequestSchema.safeParse({
        mapping: [{ column: 0, field: 'email' }],
        consent: { ...consent, email: { basis: 'consented' } },
      }).success,
    ).toBe(false);
  });

  it('parses an import while reading', () => {
    expect(
      contactImportSchema.safeParse({
        id: TAG,
        fileName: 'leads.csv',
        sizeBytes: 100,
        status: 'reading',
        failureReason: null,
        preview: null,
        mapping: null,
        consent: null,
        counts: null,
        hasErrorReport: false,
        createdAt: '2026-12-18T10:00:00.000Z',
        finishedAt: null,
      }).success,
    ).toBe(true);
  });

  it('neutralises formula cells but leaves numbers and E.164 phones alone', () => {
    expect(neutraliseCsvCell('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(neutraliseCsvCell('@SUM(A1)')).toBe(`'@SUM(A1)`);
    expect(neutraliseCsvCell('-2+3+cmd|')).toBe(`'-2+3+cmd|`);
    expect(neutraliseCsvCell('\tx')).toBe(`'\tx`);
    expect(neutraliseCsvCell('+919840011111')).toBe('+919840011111');
    expect(neutraliseCsvCell('1500.00')).toBe('1500.00');
    expect(neutraliseCsvCell('Ravi')).toBe('Ravi');
  });

  it('skips the apostrophe only for an exact plain number or + and 6–15 digits', () => {
    for (const cell of [
      '+1+cmd',
      '=1',
      '-1+2',
      '@x',
      '-1',
      '+12345',
      '+1234567890123456',
      '+91 98400',
    ]) {
      expect(neutraliseCsvCell(cell)).toBe(`'${cell}`);
    }
    for (const cell of ['0', '42', '1500.00', '+123456', '+123456789012345']) {
      expect(neutraliseCsvCell(cell)).toBe(cell);
    }
  });
});
