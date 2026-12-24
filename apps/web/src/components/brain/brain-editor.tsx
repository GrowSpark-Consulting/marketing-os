'use client';

import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InfoIcon, SuccessIcon, WarningIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import type { DraftDecision, WriteWithAiResult } from './brain-field-row';
import { BrainItemList } from './brain-item-list';
import {
  draftTargets,
  ITEM_KINDS,
  missingRequiredFields,
  type BrainEditorModel,
  type BrainItemKind,
  type BrainItemValue,
  type BrainValue,
  type DraftTarget,
} from './brain-model';
import { BrainSectionCard } from './brain-section-card';
import { DraftDecisionLockProvider, useDraftDecisionLock } from './draft-decision-lock';
import { usePendingAction, type MaybePromise } from './use-pending-action';

export type BrainEditorProps = {
  model: BrainEditorModel;
  /** The member has `drafts.write` (Owner, Admin, Editor). The API checks it again (rule 11). */
  canEdit: boolean;
  /** Business currency (ISO 4217) for new prices, and the business locale. */
  currency: string;
  locale: string;
  onSaveField: (sectionId: string, key: string, value: BrainValue) => MaybePromise;
  /** Accept or reject AI drafts: one target from a field or item, or all of them. */
  onDecideDrafts: (decision: DraftDecision, targets: DraftTarget[]) => MaybePromise;
  onSaveItem: (kind: BrainItemKind, id: string | null, value: BrainItemValue) => MaybePromise;
  onDeleteItem: (kind: BrainItemKind, id: string) => MaybePromise;
  /**
   * "Write with AI" on a field: resolves when the AI job is done (the draft arrives in the model).
   * Omit to hide it everywhere (for example until the Brain write contract lands).
   */
  onWriteFieldWithAi?:
    | ((
        sectionId: string,
        key: string,
        instruction: string | undefined,
      ) => Promise<WriteWithAiResult>)
    | undefined;
};

const ITEM_TITLES: Record<BrainItemKind, string> = {
  service: 'Services',
  offer: 'Offers',
  audience: 'Audiences',
};

const plural = (count: number, one: string, many: string) =>
  `${String(count)} ${count === 1 ? one : many}`;

function sectionDraftCount(model: BrainEditorModel, sectionId: string): number {
  return draftTargets(model).filter(
    (target) => target.type === 'field' && target.sectionId === sectionId,
  ).length;
}

function SectionNav({ model }: { model: BrainEditorModel }) {
  const links = [
    ...model.sections.map((section) => ({
      href: `#brain-section-${section.id}`,
      label: section.title,
      drafts: sectionDraftCount(model, section.id),
    })),
    ...ITEM_KINDS.map((kind) => ({
      href: `#brain-${kind}`,
      label: ITEM_TITLES[kind],
      drafts: model.items[kind].filter((item) => item.status === 'draft').length,
    })),
  ];
  return (
    <nav aria-label="Brain sections" className="lg:sticky lg:top-4">
      <ul className="relative flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
        {links.map((link) => (
          <li key={link.href} className="shrink-0">
            <a
              href={link.href}
              className="flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-body text-fg hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand"
            >
              <span>{link.label}</span>
              {link.drafts > 0 && (
                <Badge tone="brand">
                  {link.drafts}
                  <span className="sr-only"> AI {link.drafts === 1 ? 'draft' : 'drafts'}</span>
                </Badge>
              )}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Summary({
  model,
  canEdit,
  onDecideDrafts,
}: {
  model: BrainEditorModel;
  canEdit: boolean;
  onDecideDrafts: BrainEditorProps['onDecideDrafts'];
}) {
  const [confirmReject, setConfirmReject] = useState(false);
  const [running, setRunning] = useState<DraftDecision | null>(null);
  // Shared with every field and item row: Accept all and Reject all never overlap a single
  // Accept or Reject, and the other way round.
  const lock = useDraftDecisionLock();
  const decide = usePendingAction(lock);
  const targets = draftTargets(model);
  const missing = missingRequiredFields(model);
  const sectionOf = new Map(
    model.sections.flatMap((section) => section.fields.map((field) => [field, section.id])),
  );

  function decideAll(decision: DraftDecision) {
    void decide
      .run(async () => {
        setRunning(decision);
        await onDecideDrafts(decision, targets);
      })
      .then((done) => {
        setRunning(null);
        if (done) setConfirmReject(false);
      });
  }

  return (
    <Card className="flex flex-col gap-3">
      <div role="status" aria-label="Brain completeness" className="flex items-start gap-2">
        {missing.length === 0 ? (
          <>
            <SuccessIcon className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
            <p className="text-body text-fg">All required fields are filled in</p>
          </>
        ) : (
          <>
            <WarningIcon className="mt-0.5 shrink-0 text-warning-fg" aria-hidden="true" />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-body font-semibold text-fg">
                {plural(missing.length, 'required field missing', 'required fields missing')}
              </p>
              <ul className="flex flex-wrap gap-x-3 gap-y-1">
                {missing.map((field) => (
                  <li key={`${sectionOf.get(field) ?? ''}.${field.key}`}>
                    <a
                      href={`#brain-section-${sectionOf.get(field) ?? ''}`}
                      className="text-body text-brand underline-offset-2 hover:underline"
                    >
                      {field.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </div>

      {targets.length > 0 && (
        <div className="flex flex-col gap-2 rounded-md bg-brand-tint/60 p-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-body text-fg">
            <span className="font-semibold">
              {plural(targets.length, 'AI draft', 'AI drafts')} waiting for review
            </span>
            <span className="text-fg-subtle">
              {' '}
              · The AI and your modules use only accepted values.
            </span>
          </p>
          {canEdit && (
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                disabled={lock.busy}
                aria-busy={running === 'accept' || undefined}
                onClick={() => {
                  decideAll('accept');
                }}
              >
                {running === 'accept' ? 'Accepting…' : 'Accept all'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={lock.busy}
                onClick={() => {
                  setConfirmReject(true);
                }}
              >
                Reject all
              </Button>
            </div>
          )}
        </div>
      )}
      {decide.error && !confirmReject && (
        <p role="alert" className="text-caption text-danger-fg">
          {decide.error}
        </p>
      )}

      <Modal
        open={confirmReject}
        size="sm"
        onOpenChange={(open) => {
          if (!open && !decide.pending) setConfirmReject(false);
        }}
        title={`Reject all ${String(targets.length)} AI drafts?`}
        description="The drafts are discarded. Values you already accepted stay as they are."
        footer={
          <>
            <Button
              variant="secondary"
              disabled={decide.pending}
              onClick={() => {
                setConfirmReject(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={lock.busy}
              aria-busy={running === 'reject' || undefined}
              onClick={() => {
                decideAll('reject');
              }}
            >
              {running === 'reject' ? 'Rejecting…' : 'Reject all'}
            </Button>
          </>
        }
      >
        {decide.error && (
          <p role="alert" className="text-caption text-danger-fg">
            {decide.error}
          </p>
        )}
      </Modal>
    </Card>
  );
}

/**
 * The Business Brain editor (Week 2 Frontend Plan, day 8): sections, services, offers and
 * audiences, with AI drafts marked and accepted or rejected one by one or all at once.
 * Callback-driven: the page that hosts it owns the API calls (A's Brain contract, pending).
 */
export function BrainEditor({
  model,
  canEdit,
  currency,
  locale,
  onSaveField,
  onDecideDrafts,
  onSaveItem,
  onDeleteItem,
  onWriteFieldWithAi,
}: BrainEditorProps) {
  return (
    <DraftDecisionLockProvider>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[12rem_minmax(0,1fr)] lg:items-start">
        <SectionNav model={model} />
        <div className="flex min-w-0 flex-col gap-4">
          {!canEdit && (
            <p className="flex items-start gap-2 text-body text-fg-subtle">
              <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
              You can view the Business Brain. Ask an Owner, Admin or Editor to change it.
            </p>
          )}
          <Summary model={model} canEdit={canEdit} onDecideDrafts={onDecideDrafts} />
          {model.sections.map((section) => (
            <BrainSectionCard
              key={section.id}
              section={section}
              canEdit={canEdit}
              onSaveField={(key, value) => onSaveField(section.id, key, value)}
              onDecideDraft={(key, decision) =>
                onDecideDrafts(decision, [{ type: 'field', sectionId: section.id, key }])
              }
              onWriteWithAi={
                onWriteFieldWithAi &&
                ((key, instruction) => onWriteFieldWithAi(section.id, key, instruction))
              }
            />
          ))}
          {ITEM_KINDS.map((kind) => (
            <BrainItemList
              key={kind}
              kind={kind}
              items={model.items[kind]}
              canEdit={canEdit}
              currency={currency}
              locale={locale}
              onSave={(id, value) => onSaveItem(kind, id, value)}
              onDelete={(id) => onDeleteItem(kind, id)}
              onDecideDraft={(id, decision) =>
                onDecideDrafts(decision, [{ type: 'item', kind, id }])
              }
            />
          ))}
        </div>
      </div>
    </DraftDecisionLockProvider>
  );
}
