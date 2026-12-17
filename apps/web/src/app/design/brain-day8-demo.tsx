'use client';

import { useState } from 'react';
import {
  BrainEditor,
  type BrainEditorModel,
  type BrainItem,
  type BrainItemKind,
  type BrainValue,
  type DraftTarget,
} from '@/components/brain';
import { Chip, ChipGroup } from '@/components/ui/chip';

// SAMPLE DATA for design review only. No API calls: the Brain contract is pending
// (apps/web/docs/contract-requests/brain.md). Each change below is applied to local state.
const SAMPLE_BRAIN: BrainEditorModel = {
  sections: [
    {
      id: 'profile',
      title: 'Profile',
      description: 'Who you are, in your own words.',
      fields: [
        {
          key: 'name',
          label: 'Business name',
          kind: 'text',
          required: true,
          accepted: 'Smile Dental Clinic',
          draft: null,
        },
        {
          key: 'tagline',
          label: 'Tagline',
          kind: 'text',
          required: false,
          accepted: 'Gentle care for the whole family',
          draft: 'Healthy smiles for every age, right here in Chennai',
        },
        {
          key: 'description',
          label: 'Description',
          kind: 'longText',
          required: true,
          accepted: null,
          draft:
            'A family dental clinic in Anna Nagar offering check-ups, cleaning, braces and implants, open six days a week.',
        },
        {
          key: 'serviceAreas',
          label: 'Areas served',
          kind: 'list',
          required: true,
          accepted: ['Anna Nagar', 'Kilpauk'],
          draft: null,
        },
        {
          key: 'platform',
          label: 'Website platform',
          kind: 'text',
          required: false,
          readOnly: true,
          accepted: 'WordPress',
          draft: null,
        },
      ],
    },
    {
      id: 'tone',
      title: 'Tone',
      description: 'How the AI should sound when it writes for you.',
      fields: [
        {
          key: 'voice',
          label: 'Voice',
          kind: 'text',
          required: true,
          accepted: null,
          draft: null,
        },
        {
          key: 'wordsToAvoid',
          label: 'Words to avoid',
          kind: 'list',
          required: false,
          accepted: [],
          draft: ['painless', 'cheap'],
        },
      ],
    },
  ],
  items: {
    service: [
      {
        id: 'svc-1',
        status: 'accepted',
        title: 'Teeth cleaning',
        description: 'Scaling and polishing, about 45 minutes.',
        price: { amountMinor: 150000, currency: 'INR' },
      },
      {
        id: 'svc-2',
        status: 'draft',
        title: 'Clear aligners',
        description: null,
        price: null,
      },
    ],
    offer: [
      {
        id: 'off-1',
        status: 'draft',
        title: 'Free check-up in January',
        description: 'For new patients.',
        startsOn: '2027-01-01',
        endsOn: '2027-01-31',
      },
    ],
    audience: [],
  },
};

function applyFieldDecision(
  model: BrainEditorModel,
  target: DraftTarget,
  accept: boolean,
): BrainEditorModel {
  if (target.type === 'field') {
    return {
      ...model,
      sections: model.sections.map((section) =>
        section.id !== target.sectionId
          ? section
          : {
              ...section,
              fields: section.fields.map((field) =>
                field.key !== target.key
                  ? field
                  : { ...field, accepted: accept ? field.draft : field.accepted, draft: null },
              ),
            },
      ),
    };
  }
  const list = model.items[target.kind];
  return {
    ...model,
    items: {
      ...model.items,
      [target.kind]: accept
        ? list.map((item) =>
            item.id === target.id ? { ...item, status: 'accepted' as const } : item,
          )
        : list.filter((item) => item.id !== target.id),
    },
  };
}

const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 400));

export function BrainDay8Demo() {
  const [model, setModel] = useState(SAMPLE_BRAIN);
  const [canEdit, setCanEdit] = useState(true);

  async function saveField(sectionId: string, key: string, value: BrainValue) {
    await wait();
    setModel((current) => ({
      ...current,
      sections: current.sections.map((section) =>
        section.id !== sectionId
          ? section
          : {
              ...section,
              fields: section.fields.map((field) =>
                field.key === key ? { ...field, accepted: value } : field,
              ),
            },
      ),
    }));
  }

  async function saveItem(
    kind: BrainItemKind,
    id: string | null,
    value: Omit<BrainItem, 'id' | 'status'>,
  ) {
    await wait();
    setModel((current) => {
      const list = current.items[kind];
      const next = id
        ? list.map((item) =>
            item.id === id ? { ...item, ...value, status: 'accepted' as const } : item,
          )
        : [...list, { ...value, id: `${kind}-${String(Date.now())}`, status: 'accepted' as const }];
      return { ...current, items: { ...current.items, [kind]: next } };
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <ChipGroup label="View as">
        <Chip
          label="Editor"
          selected={canEdit}
          onSelectedChange={() => {
            setCanEdit(true);
          }}
        />
        <Chip
          label="Viewer"
          selected={!canEdit}
          onSelectedChange={() => {
            setCanEdit(false);
          }}
        />
      </ChipGroup>
      <BrainEditor
        model={model}
        canEdit={canEdit}
        currency="INR"
        locale="en-IN"
        onSaveField={saveField}
        onSaveItem={saveItem}
        onDeleteItem={async (kind, id) => {
          await wait();
          setModel((current) => ({
            ...current,
            items: {
              ...current.items,
              [kind]: current.items[kind].filter((item) => item.id !== id),
            },
          }));
        }}
        onDecideDrafts={async (decision, targets) => {
          await wait();
          setModel((current) =>
            targets.reduce(
              (next, target) => applyFieldDecision(next, target, decision === 'accept'),
              current,
            ),
          );
        }}
      />
    </div>
  );
}
