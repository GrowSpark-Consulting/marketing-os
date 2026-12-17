'use client';

import { Card, CardHeader } from '@/components/ui/card';
import { BrainFieldRow, type DraftDecision } from './brain-field-row';
import type { BrainSection, BrainValue } from './brain-model';
import type { MaybePromise } from './use-pending-action';

export type BrainSectionCardProps = {
  section: BrainSection;
  canEdit: boolean;
  onSaveField: (key: string, value: BrainValue) => MaybePromise;
  onDecideDraft: (key: string, decision: DraftDecision) => MaybePromise;
};

/** One Brain section (profile, tone, goals, brand kit, ...) as a card of field rows. */
export function BrainSectionCard({
  section,
  canEdit,
  onSaveField,
  onDecideDraft,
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
          />
        ))}
      </div>
    </Card>
  );
}
