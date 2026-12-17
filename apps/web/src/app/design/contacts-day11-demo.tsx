'use client';

import { useState } from 'react';
import {
  ContactDetail,
  ContactFormDialog,
  ContactList,
  CustomFieldSettings,
  DuplicateReview,
  EMPTY_FILTERS,
  type ContactDetailModel,
  type ContactFilters,
  type CustomFieldDefinition,
  type DuplicateFlag,
} from '@/components/contacts';
import { Chip, ChipGroup } from '@/components/ui/chip';

// SAMPLE DATA for design review only. Nothing here calls the API: the contacts contract is
// pending (apps/web/docs/contract-requests/contacts.md). Filtering, saving and flags are
// simulated in this page. Names, numbers and emails are made up (example.com, 203.0.113.x).

const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata', currency: 'INR' };

const SAMPLE_FIELDS: CustomFieldDefinition[] = [
  {
    id: 'f-budget',
    label: 'Budget',
    type: 'single_choice',
    choices: ['Under ₹10k', '₹10k–50k', 'Over ₹50k'],
  },
  { id: 'f-visits', label: 'Clinic visits', type: 'number' },
  { id: 'f-next', label: 'Next follow-up', type: 'date' },
];

const SAMPLE_CONTACTS: ContactDetailModel[] = [
  {
    id: 'c1',
    name: 'Ananya Rao',
    phone: '+919800000001',
    email: 'ananya@example.com',
    city: 'Chennai',
    source: 'ad_lead',
    leadStatus: 'customer',
    customerValue: { amountMinor: 1850000, currency: 'INR' },
    tags: ['implants', 'vip'],
    createdAt: '2026-12-02T04:30:00Z',
    possibleDuplicate: true,
    consent: [
      {
        channel: 'whatsapp',
        status: 'granted',
        source: 'ad_lead',
        wording: 'Yes, Smile Dental can contact me on WhatsApp about my enquiry.',
        recordedAt: '2026-12-02T04:30:00Z',
        ipAddress: null,
      },
      {
        channel: 'email',
        status: 'withdrawn',
        source: 'manual',
        wording: null,
        recordedAt: '2026-12-09T10:15:00Z',
        ipAddress: null,
      },
    ],
    customFields: { 'f-budget': 'Over ₹50k', 'f-visits': 2, 'f-next': '2026-12-22' },
    timeline: [
      {
        id: 't4',
        kind: 'lead_status',
        summary: 'Lead status changed to Customer (₹18,500.00)',
        actorLabel: 'Meera',
        occurredAt: '2026-12-12T07:00:00Z',
      },
      {
        id: 't3',
        kind: 'consent',
        summary: 'Email consent withdrawn',
        detail: 'Asked by phone not to get emails.',
        actorLabel: 'Meera',
        occurredAt: '2026-12-09T10:15:00Z',
      },
      {
        id: 't2',
        kind: 'lead_status',
        summary: 'Lead status changed to Contacted',
        actorLabel: 'Meera',
        occurredAt: '2026-12-03T06:00:00Z',
      },
      {
        id: 't1',
        kind: 'ad_lead',
        summary: 'Came in from a Meta lead ad',
        detail: 'Implant consultation, December',
        actorLabel: 'System',
        occurredAt: '2026-12-02T04:30:00Z',
      },
    ],
  },
  {
    id: 'c2',
    name: 'Ananya R',
    phone: '+919800000001',
    email: null,
    city: null,
    source: 'form',
    leadStatus: 'new',
    customerValue: null,
    tags: [],
    createdAt: '2026-12-14T09:00:00Z',
    possibleDuplicate: true,
    consent: [
      {
        channel: 'whatsapp',
        status: 'granted',
        source: 'form',
        wording: 'Send me appointment reminders on WhatsApp',
        recordedAt: '2026-12-14T09:00:00Z',
        ipAddress: '203.0.113.24',
      },
    ],
    customFields: {},
    timeline: [
      {
        id: 't5',
        kind: 'form',
        summary: 'Sent the website contact form',
        actorLabel: 'System',
        occurredAt: '2026-12-14T09:00:00Z',
      },
    ],
  },
  {
    id: 'c3',
    name: 'Rahul Menon',
    phone: null,
    email: 'rahul.menon@example.com',
    city: 'Kochi',
    source: 'import',
    leadStatus: 'lost',
    customerValue: null,
    tags: ['whitening'],
    createdAt: '2026-11-20T09:00:00Z',
    possibleDuplicate: false,
    consent: [],
    customFields: { 'f-budget': 'Under ₹10k' },
    timeline: [],
  },
];

type View = 'list' | 'detail' | 'duplicates' | 'fields' | 'loading' | 'empty' | 'viewer';

function wait() {
  return new Promise((resolve) => setTimeout(resolve, 600));
}

function matches(contact: ContactDetailModel, filters: ContactFilters): boolean {
  const search = filters.search.toLowerCase();
  const haystack = [contact.name, contact.phone, contact.email].join(' ').toLowerCase();
  if (search && !haystack.includes(search)) return false;
  if (filters.tag && !contact.tags.includes(filters.tag)) return false;
  if (filters.source && contact.source !== filters.source) return false;
  if (filters.leadStatus && contact.leadStatus !== filters.leadStatus) return false;
  if (filters.city && contact.city?.toLowerCase() !== filters.city.toLowerCase()) return false;
  const day = contact.createdAt.slice(0, 10);
  if (filters.createdFrom && day < filters.createdFrom) return false;
  if (filters.createdTo && day > filters.createdTo) return false;
  return true;
}

export function ContactsDay11Demo() {
  const [view, setView] = useState<View>('list');
  const [contacts, setContacts] = useState(SAMPLE_CONTACTS);
  const [fields, setFields] = useState(SAMPLE_FIELDS);
  const [filters, setFilters] = useState<ContactFilters>(EMPTY_FILTERS);
  const [selectedId, setSelectedId] = useState('c1');
  const [flagOpen, setFlagOpen] = useState(true);
  const [adding, setAdding] = useState(false);

  const selected = contacts.find((contact) => contact.id === selectedId);
  const tags = [...new Set(contacts.flatMap((contact) => contact.tags))].sort();
  const first = contacts[0];
  const second = contacts[1];
  const flags: DuplicateFlag[] =
    flagOpen && first && second
      ? [
          {
            id: 'd1',
            matchedOn: ['phone'],
            contacts: [first, second],
            flaggedAt: '2026-12-14T09:00:00Z',
          },
        ]
      : [];

  function update(id: string, change: (contact: ContactDetailModel) => ContactDetailModel) {
    setContacts((current) =>
      current.map((contact) => (contact.id === id ? change(contact) : contact)),
    );
  }

  // The demo opens a contact through a hash link; the real route is /b/{businessId}/contacts/{id}.
  const hrefFor = (id: string) => `#contact-${id}`;

  const views: [View, string][] = [
    ['list', 'List'],
    ['detail', 'Contact page'],
    ['viewer', 'Contact page (Viewer)'],
    ['duplicates', 'Duplicate review'],
    ['fields', 'Custom field settings'],
    ['loading', 'Loading'],
    ['empty', 'Empty'],
  ];

  return (
    <div
      className="flex flex-col gap-4"
      onClickCapture={(event) => {
        const link = (event.target as HTMLElement).closest('a');
        const href = link?.getAttribute('href') ?? '';
        if (href.startsWith('#contact-')) {
          event.preventDefault();
          setSelectedId(href.slice('#contact-'.length));
          setView('detail');
        } else if (href === '#contacts' || href === '#duplicates') {
          event.preventDefault();
          setView(href === '#contacts' ? 'list' : 'duplicates');
        }
      }}
    >
      <ChipGroup label="Contacts demo state">
        {views.map(([value, label]) => (
          <Chip
            key={value}
            label={label}
            selected={view === value}
            onSelectedChange={() => {
              setView(value);
            }}
          />
        ))}
      </ChipGroup>

      {(view === 'list' || view === 'loading' || view === 'empty') && (
        <ContactList
          state={
            view === 'loading'
              ? { status: 'loading' }
              : {
                  status: 'success',
                  contacts: view === 'empty' ? [] : contacts.filter((c) => matches(c, filters)),
                }
          }
          filters={filters}
          onFiltersChange={setFilters}
          tagOptions={tags}
          business={BUSINESS}
          hrefFor={hrefFor}
          duplicateCount={flags.length}
          duplicatesHref="#duplicates"
          onAddContact={() => {
            setAdding(true);
          }}
        />
      )}

      {(view === 'detail' || view === 'viewer') && (
        <ContactDetail
          state={selected ? { status: 'success', contact: selected } : { status: 'not_found' }}
          business={BUSINESS}
          customFieldDefinitions={fields}
          tagSuggestions={tags}
          canEdit={view === 'detail'}
          canDelete={view === 'detail'}
          backHref="#contacts"
          duplicatesHref="#duplicates"
          onUpdateDetails={async (value) => {
            await wait();
            update(selectedId, (contact) => ({ ...contact, ...value }));
            return undefined;
          }}
          onChangeLeadStatus={async (change) => {
            await wait();
            update(selectedId, (contact) => ({
              ...contact,
              leadStatus: change.status,
              customerValue: change.customerValue,
            }));
          }}
          onAddTag={async (tag) => {
            await wait();
            update(selectedId, (contact) => ({ ...contact, tags: [...contact.tags, tag] }));
          }}
          onRemoveTag={async (tag) => {
            await wait();
            update(selectedId, (contact) => ({
              ...contact,
              tags: contact.tags.filter((t) => t !== tag),
            }));
          }}
          onSaveCustomFields={async (changes) => {
            await wait();
            update(selectedId, (contact) => ({
              ...contact,
              customFields: { ...contact.customFields, ...changes },
            }));
          }}
          onDelete={async () => {
            await wait();
            setContacts((current) => current.filter((contact) => contact.id !== selectedId));
            setView('list');
          }}
        />
      )}

      {view === 'duplicates' && (
        <DuplicateReview
          state={{ status: 'success', flags }}
          business={BUSINESS}
          hrefFor={hrefFor}
          backHref="#contacts"
          canDecide
          onNotDuplicate={async () => {
            await wait();
            setFlagOpen(false);
            setContacts((current) =>
              current.map((contact) => ({ ...contact, possibleDuplicate: false })),
            );
          }}
        />
      )}

      {view === 'fields' && (
        <CustomFieldSettings
          definitions={fields}
          canManage
          onCreate={async (definition) => {
            await wait();
            setFields((current) => [
              ...current,
              { ...definition, id: `f-${String(current.length + 1)}` },
            ]);
          }}
          onDelete={async (id) => {
            await wait();
            setFields((current) => current.filter((field) => field.id !== id));
          }}
        />
      )}

      <ContactFormDialog
        open={adding}
        onOpenChange={setAdding}
        onSubmit={async (value) => {
          await wait();
          const id = `c${String(contacts.length + 1)}`;
          setContacts((current) => [
            {
              id,
              ...value,
              source: 'manual',
              leadStatus: 'new',
              customerValue: null,
              tags: [],
              createdAt: new Date().toISOString(),
              possibleDuplicate: false,
              consent: [],
              customFields: {},
              timeline: [],
            },
            ...current,
          ]);
          return undefined;
        }}
      />
    </div>
  );
}
