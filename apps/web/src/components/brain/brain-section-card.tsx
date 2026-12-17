'use client';

import { Card, CardHeader } from '@/components/ui/card';
import { BrainFieldRow, type DraftDecision, type WriteWithAiResult } from './brain-field-row';
import type { BrainSection, BrainValue } from './brain-model';
import type { MaybePromise } from './use-pending-action';

export type BrainSectionCardProps = {
  section: BrainSection;
  canEdit: boolean;
  onSaveField: (key: string, value: BrainValue) => MaybePromise;
  onDecideDraft: (key: string, decision: DraftDecision) => MaybePromise;
  /** Omit to hide "Write with AI" on every field of the section. */
  onWriteWithAi?:
    ((key: string, instruction: string | undefined) => Promise<WriteWithAiResult>) | undefined;
};

/** One Brain section (profile, tone, goals, brand kit, ...) as a card of field rows. */
export function BrainSectionCard({
  section,
  canEdit,
  onSaveField,
  onDecideDraft,
  onWriteWithAi,
}: BrainSectionCardProps) {
  const titleId = `brain-section-${section.id}-title`;
  return (
    <Card id={`brain-section-${section.id}`} aria-labelledby={titleId} className="scroll-mt-4">
      <CardHeader
        className="mb-0"
        title={<span id={titleId}>{section.title}</span>}
        description={section.description}
      />
      <div className="divide-y divide-stroke">
        {section.fields.map((field) => (
          <BrainFieldRow
            key={field.key}
            field={field}
            canEdit={canEdit}
            onSave={(value) => onSaveField(field.key, value)}
            onDecideDraft={(decision) => onDecideDraft(field.key, decision)}
            onWriteWithAi={
              onWriteWithAi && ((instruction) => onWriteWithAi(field.key, instruction))
            }
          />
        ))}
      </div>
    </Card>
  );
}
