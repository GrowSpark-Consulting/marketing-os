import { describe, expect, it } from 'vitest';
import {
  activeFilterCount,
  consentFor,
  contactDisplayName,
  createdRangeError,
  EMPTY_FILTERS,
  hasAnyFilter,
  parseChoices,
  parseCustomFieldInput,
  validateContactInput,
  validateCustomFieldDefinition,
  validateCustomFieldEdit,
  validateLeadStatus,
  type ConsentRecord,
  type CustomFieldDefinition,
} from './contact-model';

describe('filters', () => {
  it('counts set filters, not the search box', () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTERS, search: 'priya', tag: 'vip', city: 'Pune' })).toBe(
      2,
    );
    expect(hasAnyFilter({ ...EMPTY_FILTERS, search: '  ' })).toBe(false);
    expect(hasAnyFilter({ ...EMPTY_FILTERS, search: 'priya' })).toBe(true);
  });

  it('refuses a created range that ends before it starts', () => {
    expect(createdRangeError({ ...EMPTY_FILTERS, createdFrom: '2026-12-10' })).toBeNull();
    expect(
      createdRangeError({ ...EMPTY_FILTERS, createdFrom: '2026-12-10', createdTo: '2026-12-10' }),
    ).toBeNull();
    expect(
      createdRangeError({ ...EMPTY_FILTERS, createdFrom: '2026-12-10', createdTo: '2026-12-01' }),
    ).toMatch(/on or after/);
  });
});

describe('contactDisplayName', () => {
  it('falls back from name to phone to email', () => {
    expect(contactDisplayName({ name: 'Priya', phone: '+919876543210', email: null })).toBe(
      'Priya',
    );
    expect(contactDisplayName({ name: ' ', phone: '+919876543210', email: 'a@b.in' })).toBe(
      '+919876543210',
    );
    expect(contactDisplayName({ name: null, phone: null, email: 'a@b.in' })).toBe('a@b.in');
    expect(contactDisplayName({ name: null, phone: null, email: null })).toBe('Unnamed contact');
  });
});

describe('validateLeadStatus', () => {
  it('carries no value for statuses other than customer', () => {
    expect(validateLeadStatus({ status: 'lost', valueText: '500', currency: 'INR' })).toEqual({
      ok: true,
      value: { status: 'lost', customerValue: null },
    });
  });

  it('needs a customer value in integer minor units', () => {
    expect(
      validateLeadStatus({ status: 'customer', valueText: '25,000.50', currency: 'INR' }),
    ).toEqual({
      ok: true,
      value: { status: 'customer', customerValue: { amountMinor: 2500050, currency: 'INR' } },
    });
    expect(validateLeadStatus({ status: 'customer', valueText: '', currency: 'INR' })).toEqual({
      ok: false,
      error: 'Enter the customer value.',
    });
    expect(validateLeadStatus({ status: 'customer', valueText: '1.234', currency: 'INR' })).toEqual(
      {
        ok: false,
        error: 'Use at most 2 decimal places.',
      },
    );
    expect(validateLeadStatus({ status: 'customer', valueText: '-5', currency: 'INR' }).ok).toBe(
      false,
    );
  });
});

describe('consentFor', () => {
  const records: ConsentRecord[] = [
    {
      channel: 'whatsapp',
      status: 'granted',
      source: 'form',
      wording: 'Send me offers on WhatsApp',
      recordedAt: '2026-12-01T10:00:00Z',
      ipAddress: '203.0.113.7',
    },
    {
      channel: 'whatsapp',
      status: 'withdrawn',
      source: 'manual',
      wording: null,
      recordedAt: '2026-12-05T10:00:00Z',
      ipAddress: null,
    },
  ];

  it('returns the latest record for the channel', () => {
    expect(consentFor(records, 'whatsapp')?.status).toBe('withdrawn');
  });

  it('returns null when nothing was recorded', () => {
    expect(consentFor(records, 'email')).toBeNull();
  });
});

describe('parseCustomFieldInput', () => {
  const choice: CustomFieldDefinition = {
    id: 'f1',
    label: 'Budget',
    type: 'single_choice',
    choices: ['Low', 'High'],
  };

  it('clears the field on blank input', () => {
    expect(parseCustomFieldInput(choice, '  ')).toEqual({ ok: true, value: null });
  });

  it('checks each type', () => {
    expect(parseCustomFieldInput({ id: 'a', label: 'A', type: 'text' }, ' hi ')).toEqual({
      ok: true,
      value: 'hi',
    });
    expect(parseCustomFieldInput({ id: 'n', label: 'N', type: 'number' }, '12.5')).toEqual({
      ok: true,
      value: 12.5,
    });
    expect(parseCustomFieldInput({ id: 'n', label: 'N', type: 'number' }, '12a').ok).toBe(false);
    expect(parseCustomFieldInput({ id: 'd', label: 'D', type: 'date' }, '2026-12-17')).toEqual({
      ok: true,
      value: '2026-12-17',
    });
    expect(parseCustomFieldInput({ id: 'd', label: 'D', type: 'date' }, '2026-02-31').ok).toBe(
      false,
    );
    expect(parseCustomFieldInput(choice, 'High')).toEqual({ ok: true, value: 'High' });
    expect(parseCustomFieldInput(choice, 'Medium').ok).toBe(false);
  });
});

describe('custom field definitions', () => {
  it('parses one choice per line without blanks or repeats', () => {
    expect(parseChoices('Low\n\n High \nLow')).toEqual(['Low', 'High']);
  });

  it('needs a unique name and two choices for single choice', () => {
    const existing: CustomFieldDefinition[] = [{ id: 'f1', label: 'Budget', type: 'text' }];
    expect(
      validateCustomFieldDefinition({ label: 'budget', type: 'text', choicesText: '' }, existing),
    ).toEqual({ ok: false, errors: { label: 'A field with this name already exists.' } });
    expect(
      validateCustomFieldDefinition({ label: 'Size', type: 'single_choice', choicesText: 'S' }, []),
    ).toEqual({ ok: false, errors: { choices: 'Enter at least two choices, one per line.' } });
    expect(
      validateCustomFieldDefinition(
        { label: ' Size ', type: 'single_choice', choicesText: 'S\nM' },
        [],
      ),
    ).toEqual({ ok: true, value: { label: 'Size', type: 'single_choice', choices: ['S', 'M'] } });
  });
});

describe('validateContactInput', () => {
  it('needs a phone or an email', () => {
    expect(validateContactInput({ name: 'Priya', phone: '', email: '', city: '' })).toEqual({
      ok: false,
      errors: { phone: 'Enter a phone number or an email.' },
    });
  });

  it('trims values and turns blanks into null', () => {
    expect(
      validateContactInput({ name: ' Priya ', phone: '+91 98765 43210', email: '', city: ' ' }),
    ).toEqual({
      ok: true,
      value: { name: 'Priya', phone: '+91 98765 43210', email: null, city: null },
    });
  });

  it('refuses a phone or email with the wrong shape', () => {
    const result = validateContactInput({ name: '', phone: 'call me', email: 'nope', city: '' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.phone).toMatch(/phone number such as/);
      expect(result.errors.email).toMatch(/email such as/);
    }
  });
});

describe('validateCustomFieldEdit', () => {
  const existing = [
    { id: 'a', label: 'Budget', type: 'single_choice' as const, choices: ['Low', 'High'] },
    { id: 'b', label: 'Visits', type: 'number' as const },
  ];

  it('allows keeping the field’s own name and drops blank new choices', () => {
    const result = validateCustomFieldEdit(
      {
        label: ' Budget ',
        type: 'single_choice',
        choices: [
          { originalIndex: 0, label: 'Low ' },
          { originalIndex: null, label: '  ' },
        ],
      },
      'a',
      existing,
    );
    expect(result).toEqual({
      ok: true,
      value: { label: 'Budget', choices: [{ originalIndex: 0, label: 'Low' }] },
    });
  });

  it('refuses another field’s name, an emptied existing choice and repeats', () => {
    const taken = validateCustomFieldEdit(
      { label: 'visits', type: 'number', choices: [] },
      'a',
      existing,
    );
    expect(taken.ok).toBe(false);
    const emptied = validateCustomFieldEdit(
      { label: 'Budget', type: 'single_choice', choices: [{ originalIndex: 0, label: '' }] },
      'a',
      existing,
    );
    expect(!emptied.ok && emptied.errors.choices).toMatch(/cannot be empty/);
    const repeated = validateCustomFieldEdit(
      {
        label: 'Budget',
        type: 'single_choice',
        choices: [
          { originalIndex: 0, label: 'Low' },
          { originalIndex: null, label: 'LOW' },
        ],
      },
      'a',
      existing,
    );
    expect(!repeated.ok && repeated.errors.choices).toMatch(/only once/);
  });
});
