/** Sample contacts for the contacts component tests. Not used by the app. */
import type { ContactDetail, ContactSummary, CustomFieldDefinition } from './contact-model';

export const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata', currency: 'INR' };

export const PRIYA: ContactSummary = {
  id: 'c1',
  name: 'Priya Sharma',
  phone: '+919876543210',
  email: 'priya@example.com',
  city: 'Pune',
  source: 'ad_lead',
  leadStatus: 'customer',
  customerValue: { amountMinor: 2500000, currency: 'INR' },
  tags: ['vip'],
  createdAt: '2026-12-10T05:30:00Z',
  possibleDuplicate: false,
};

export const RAVI: ContactSummary = {
  id: 'c2',
  name: null,
  phone: '+919812345678',
  email: null,
  city: null,
  source: 'form',
  leadStatus: 'new',
  customerValue: null,
  tags: [],
  createdAt: '2026-12-15T05:30:00Z',
  possibleDuplicate: true,
};

export const DEFINITIONS: CustomFieldDefinition[] = [
  { id: 'f-budget', label: 'Budget', type: 'single_choice', choices: ['Low', 'High'] },
  { id: 'f-visits', label: 'Visits', type: 'number' },
  { id: 'f-birthday', label: 'Birthday', type: 'date' },
];

export const PRIYA_DETAIL: ContactDetail = {
  ...PRIYA,
  consent: [
    {
      channel: 'whatsapp',
      status: 'granted',
      source: 'ad_lead',
      wording: 'Yes, send me updates on WhatsApp',
      recordedAt: '2026-12-10T05:30:00Z',
      ipAddress: '203.0.113.7',
    },
  ],
  customFields: { 'f-budget': 'High', 'f-visits': 3, 'f-birthday': null },
  timeline: [
    {
      id: 't2',
      kind: 'lead_status',
      summary: 'Lead status changed to Customer',
      actorLabel: 'Dhruv',
      occurredAt: '2026-12-12T09:00:00Z',
    },
    {
      id: 't1',
      kind: 'ad_lead',
      summary: 'Came in from a Meta lead ad',
      detail: 'Winter offer campaign',
      actorLabel: 'System',
      occurredAt: '2026-12-10T05:30:00Z',
    },
  ],
};
