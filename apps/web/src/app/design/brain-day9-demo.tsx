'use client';

import { useState } from 'react';
import { AiWorkingState } from '@/components/ai/ai-working-state';
import {
  BrainEditor,
  BrochureUpload,
  FoundItemsCard,
  type BrainEditorModel,
  type BrainValue,
  type BrochureFormat,
  type DraftTarget,
  type FoundItemGroup,
  type UploadProgress,
  type WriteWithAiResult,
} from '@/components/brain';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';

// SAMPLE DATA for design review only. Nothing here calls the API or R2: the Brain write, upload
// and found-items contracts are pending (apps/web/docs/contract-requests/brain-ai-and-brochure.md).
// Every result below is simulated in this page and is never a real AI, upload or extraction result.

// Sample limits from the Week 2 Backend Plan (day 9), pending the contract (item 10).
const SAMPLE_FORMATS: readonly BrochureFormat[] = [
  { label: 'PDF', extension: '.pdf', mimeType: 'application/pdf' },
  {
    label: 'DOCX',
    extension: '.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  { label: 'TXT', extension: '.txt', mimeType: 'text/plain' },
];
const SAMPLE_MAX_BYTES = 10 * 1024 * 1024;

const SAMPLE_BRAIN: BrainEditorModel = {
  sections: [
    {
      id: 'profile',
      title: 'Profile',
      fields: [
        {
          key: 'description',
          label: 'Description',
          kind: 'longText',
          required: true,
          accepted: 'A dental clinic in Anna Nagar.',
          draft: null,
        },
        {
          key: 'tagline',
          label: 'Tagline',
          kind: 'text',
          required: false,
          accepted: null,
          draft: null,
        },
        {
          key: 'languages',
          label: 'Languages',
          kind: 'list',
          required: false,
          accepted: ['English'],
          draft: null,
        },
        {
          key: 'website',
          label: 'Website',
          kind: 'url',
          required: false,
          accepted: 'https://smiledental.example',
          draft: null,
        },
      ],
    },
  ],
  items: { service: [], offer: [], audience: [] },
};

const SAMPLE_AI_DRAFTS: Record<string, BrainValue> = {
  description:
    'A friendly family dental clinic in Anna Nagar, Chennai, offering check-ups, cleaning, braces and implants six days a week.',
  languages: ['English', 'Tamil'],
};

const SAMPLE_FOUND: readonly FoundItemGroup[] = [
  {
    id: 'about',
    title: 'About your business',
    items: [
      { id: 'f1', label: 'Business name', value: 'Smile Dental Clinic', confidence: 'high' },
      {
        id: 'f2',
        label: 'Description',
        value: 'Complete dental care for families, from first check-ups to implants.',
        confidence: 'high',
        multiline: true,
      },
    ],
  },
  {
    id: 'services',
    title: 'Services and prices',
    items: [
      { id: 'f3', label: 'Teeth cleaning', value: '₹1,500', confidence: 'high' },
      { id: 'f4', label: 'Clear aligners', value: 'From ₹45,000', confidence: 'low' },
    ],
  },
  {
    id: 'contact',
    title: 'Contact details',
    items: [
      { id: 'f5', label: 'Phone', value: '+91 98400 00000', confidence: 'high' },
      { id: 'f6', label: 'Opening hours', value: 'Mon–Sat 9 am – 8 pm', confidence: 'low' },
    ],
  },
];

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

function applyDecision(model: BrainEditorModel, target: DraftTarget, accept: boolean) {
  if (target.type !== 'field') return model;
  return {
    ...model,
    sections: model.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) =>
        section.id === target.sectionId && field.key === target.key
          ? { ...field, accepted: accept ? field.draft : field.accepted, draft: null }
          : field,
      ),
    })),
  };
}

type BrochureStep = 'upload' | 'reading' | 'review';

export function BrainDay9Demo() {
  const [model, setModel] = useState(SAMPLE_BRAIN);
  const [canEdit, setCanEdit] = useState(true);
  const [failAi, setFailAi] = useState(false);
  const [failUpload, setFailUpload] = useState(false);
  const [step, setStep] = useState<BrochureStep>('upload');
  const [fileName, setFileName] = useState('');
  const [run, setRun] = useState(0);

  async function writeWithAi(sectionId: string, key: string): Promise<WriteWithAiResult> {
    await wait(1500);
    if (failAi) throw new Error('Sample failure');
    const draft = SAMPLE_AI_DRAFTS[key];
    if (draft === undefined) return 'empty';
    setModel((current) => ({
      ...current,
      sections: current.sections.map((section) => ({
        ...section,
        fields: section.fields.map((field) =>
          section.id === sectionId && field.key === key ? { ...field, draft } : field,
        ),
      })),
    }));
    return 'drafted';
  }

  async function upload(file: File, { onProgress, signal }: UploadProgress) {
    for (let tenth = 1; tenth <= 10; tenth += 1) {
      await wait(250, signal);
      onProgress(tenth / 10);
      if (failUpload && tenth === 6) throw new Error('Sample failure');
    }
    setFileName(file.name);
    setStep('reading');
    void wait(2000).then(() => {
      setStep('review');
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone="warning">Sample data: simulated in this page, no API calls</Badge>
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
        <ChipGroup label="Simulate failures">
          <Chip label="AI fails" selected={failAi} onSelectedChange={setFailAi} />
          <Chip label="Upload fails" selected={failUpload} onSelectedChange={setFailUpload} />
        </ChipGroup>
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-subtitle font-semibold text-fg">Write with AI</h3>
        <p className="text-body text-fg-subtle">
          Description and Languages get a sample draft; Tagline shows the “nothing to write” result;
          Website (a link) does not offer AI.
        </p>
        <BrainEditor
          model={model}
          canEdit={canEdit}
          currency="INR"
          locale="en-IN"
          onSaveField={async (sectionId, key, value) => {
            await wait(400);
            setModel((current) => ({
              ...current,
              sections: current.sections.map((section) => ({
                ...section,
                fields: section.fields.map((field) =>
                  section.id === sectionId && field.key === key
                    ? { ...field, accepted: value }
                    : field,
                ),
              })),
            }));
          }}
          onDecideDrafts={async (decision, targets) => {
            await wait(400);
            setModel((current) =>
              targets.reduce(
                (next, target) => applyDecision(next, target, decision === 'accept'),
                current,
              ),
            );
          }}
          onSaveItem={() => wait(400)}
          onDeleteItem={() => wait(400)}
          onWriteFieldWithAi={writeWithAi}
        />
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-subtitle font-semibold text-fg">Brochure upload and confirm card</h3>
        <p className="text-body text-fg-subtle">
          Choose any PDF, DOCX or TXT file: it stays in your browser. Progress, reading and the
          found items are simulated.
        </p>
        {step === 'upload' && (
          <BrochureUpload
            formats={SAMPLE_FORMATS}
            maxBytes={SAMPLE_MAX_BYTES}
            locale="en-IN"
            disabled={!canEdit}
            onUpload={upload}
          />
        )}
        {step === 'reading' && (
          <AiWorkingState
            phase="working"
            taskLabel="Reading your brochure…"
            statusLabel={`${fileName} (sample)`}
          />
        )}
        {step === 'review' && (
          <>
            <FoundItemsCard
              key={run}
              title={`Found in ${fileName} (sample)`}
              groups={SAMPLE_FOUND}
              canEdit={canEdit}
              onConfirm={async () => {
                await wait(800);
              }}
            />
            <div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setRun((value) => value + 1);
                  setStep('upload');
                }}
              >
                Start the sample again
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
