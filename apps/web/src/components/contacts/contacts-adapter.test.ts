import type { ContactTimelineEvent, CustomField } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { EMPTY_FILTERS } from './contact-model';
import {
  contactFieldErrors,
  toContactListQuery,
  toContractCustomFieldValues,
  toCreateCustomFieldBody,
  toCustomFieldDefinition,
  toTimelineEvent,
  toUpdateContactBody,
  toViewCustomFieldValues,
  withTag,
  withoutTag,
} from './contacts-adapter';

const at = '2026-12-18T10:00:00.000Z';
const CHOICE_FIELD: CustomField = {
  id: '01900000-0000-7000-8000-000000000001',
  label: 'Preferred time',
  type: 'single_choice',
  choices: [
    { id: '01900000-0000-7000-8000-0000000000a1', label: 'Morning' },
    { id: '01900000-0000-7000-8000-0000000000a2', label: 'Evening' },
  ],
  position: 0,
  createdAt: at,
  updatedAt: at,
};
const DATE_FIELD: CustomField = {
  ...CHOICE_FIELD,
  id: '01900000-0000-7000-8000-000000000002',
  label: 'Last visit',
  type: 'date',
  choices: [],
};

function event(type: string, data: ContactTimelineEvent['data'] = {}): ContactTimelineEvent {
  return {
    id: '01900000-0000-7000-8000-0000000000e1',
    type,
    actor: { type: 'user', userId: null, name: 'Priya' },
    reason: null,
    data,
    occurredAt: at,
  };
}

describe('contacts adapter', () => {
  it('maps single-choice values between choice IDs and labels', () => {
    expect(toCustomFieldDefinition(CHOICE_FIELD).choices).toEqual(['Morning', 'Evening']);
    expect(toCustomFieldDefinition(DATE_FIELD).choices).toBeUndefined();
    const values = {
      [CHOICE_FIELD.id]: '01900000-0000-7000-8000-0000000000a2',
      [DATE_FIELD.id]: '2026-11-02',
      // A value of an archived field: hidden.
      '01900000-0000-7000-8000-000000000009': 'kept but hidden',
    };
    expect(toViewCustomFieldValues(values, [CHOICE_FIELD, DATE_FIELD])).toEqual({
      [CHOICE_FIELD.id]: 'Evening',
      [DATE_FIELD.id]: '2026-11-02',
    });
    expect(
      toContractCustomFieldValues({ [CHOICE_FIELD.id]: 'morning', [DATE_FIELD.id]: null }, [
        CHOICE_FIELD,
        DATE_FIELD,
      ]),
    ).toEqual({ [CHOICE_FIELD.id]: '01900000-0000-7000-8000-0000000000a1', [DATE_FIELD.id]: null });
    expect(
      toCreateCustomFieldBody({ label: 'Size', type: 'single_choice', choices: ['S', 'M'] }),
    ).toEqual({ label: 'Size', type: 'single_choice', choices: ['S', 'M'] });
    expect(toCreateCustomFieldBody({ label: 'Notes', type: 'text' })).toEqual({
      label: 'Notes',
      type: 'text',
    });
  });

  it('builds the list query, with tag IDs for tag names', () => {
    const tags = new Map([['braces', 'tag-1']]);
    expect(
      toContactListQuery(
        {
          ...EMPTY_FILTERS,
          search: ' a ',
          tag: 'Braces',
          source: 'form',
          leadStatus: 'new',
          city: ' Chennai ',
          createdFrom: '2026-12-01',
        },
        tags,
      ),
    ).toEqual({
      tag: ['tag-1'],
      source: ['form'],
      leadStatus: ['new'],
      city: 'Chennai',
      createdFrom: '2026-12-01',
    });
    expect(toContactListQuery({ ...EMPTY_FILTERS, search: 'Priya' }, tags)).toEqual({ q: 'Priya' });
    // A tag that no longer exists cannot match anything.
    expect(toContactListQuery({ ...EMPTY_FILTERS, tag: 'Gone' }, tags)).toBeNull();
  });

  it('sends only the changed details', () => {
    const current = { name: 'Priya', phone: '+919876543210', email: 'p@example.in', city: null };
    expect(
      toUpdateContactBody(
        { name: 'Priya', phone: '+91 98765 43210', email: 'P@example.in', city: null },
        current,
      ),
    ).toBeNull();
    expect(
      toUpdateContactBody(
        { name: 'Priya S', phone: null, email: 'p@example.in', city: 'Pune' },
        current,
      ),
    ).toEqual({ name: 'Priya S', phone: null, city: 'Pune' });
    expect(withTag(['VIP'], ' vip ')).toEqual(['VIP']);
    expect(withTag(['VIP'], 'Braces')).toEqual(['VIP', 'Braces']);
    expect(withoutTag(['VIP', 'Braces'], 'vip')).toEqual(['Braces']);
  });

  it('puts the server’s phone and email issues on their fields', () => {
    const error = new ApiRequestError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid',
      requestId: null,
      details: {
        issues: [
          { path: 'phone', code: 'invalid_phone', message: 'Not a phone' },
          { path: 'email', code: 'invalid_format', message: 'Not an email' },
        ],
      },
    });
    expect(contactFieldErrors(error)).toEqual({
      phone: 'Enter a phone number such as +91 98765 43210.',
      email: 'Not an email',
    });
    expect(contactFieldErrors(new Error('x'))).toBeUndefined();
  });

  it('writes one sentence per timeline event and never hides unknown ones', () => {
    const fields = [CHOICE_FIELD];
    expect(
      toTimelineEvent(
        event('lead_status.changed', {
          from: 'contacted',
          to: 'customer',
          customerValue: { amountMinor: 150000, currency: 'INR' },
        }),
        fields,
        'en-IN',
      ),
    ).toMatchObject({
      kind: 'lead_status',
      summary: 'Lead status changed to Customer',
      detail: expect.stringContaining('1,500') as unknown,
      actorLabel: 'Priya',
    });
    expect(
      toTimelineEvent(
        event('contact.updated', { changes: { city: {}, [CHOICE_FIELD.id]: {} } }),
        fields,
        'en-IN',
      ).summary,
    ).toBe('Changed city, Preferred time');
    expect(
      toTimelineEvent(
        event('consent.recorded', { channel: 'whatsapp', status: 'withdrawn', source: 'manual' }),
        fields,
        'en-IN',
      ),
    ).toMatchObject({ summary: 'WhatsApp consent withdrawn', detail: 'Recorded by a team member' });
    expect(
      toTimelineEvent(event('note.added', { text: 'Call back' }), fields, 'en-IN'),
    ).toMatchObject({
      kind: 'note',
      detail: 'Call back',
    });
    const future = toTimelineEvent(
      {
        ...event('form.submitted'),
        actor: { type: 'ai', userId: null, name: null },
        reason: 'Matched by phone',
      },
      fields,
      'en-IN',
    );
    expect(future).toMatchObject({
      summary: 'Form submitted',
      detail: 'Matched by phone',
      actorLabel: 'AI',
    });
  });
});
