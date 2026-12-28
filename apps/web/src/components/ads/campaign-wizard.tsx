'use client';

import type { CampaignDraft } from '@marketing-os/contracts';
import { useRef, useState } from 'react';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { cx } from '@/lib/cx';
import type { EditableStep } from '@/lib/api/endpoints-campaigns';
import { describeError } from '@/lib/api/errors';
import { AdSetStep } from './ad-set-step';
import { STEP_BADGES, WIZARD_STEPS, visibleIssues } from './campaign-model';
import { CampaignStep } from './campaign-step';
import { useCampaignDraft, useUnsavedWarning } from './use-campaign-draft';

const EDITABLE = WIZARD_STEPS.filter((item) => item.edit);

export type CampaignWizardProps = {
  businessId: string;
  draftId: string;
  initialStep: EditableStep;
  /** Owner, Admin and Editor (`drafts.write`). */
  canEdit: boolean;
};

/** The campaign wizard: one step at a time, each saved on its own (V1 plan 3.1). */
export function CampaignWizard({ businessId, draftId, initialStep, canEdit }: CampaignWizardProps) {
  const wizard = useCampaignDraft(businessId, draftId);
  const { draft, edits, saving, failure } = wizard;
  const [step, setStep] = useState<EditableStep>(initialStep);
  /** Steps where "Next" was pressed: empty fields are marked from then on, not while typing. */
  const [tried, setTried] = useState<ReadonlySet<EditableStep>>(new Set());
  const formRef = useRef<HTMLFormElement>(null);
  const isDirty = (of: EditableStep) => Object.keys(edits[of]).length > 0;
  useUnsavedWarning(EDITABLE.some((item) => isDirty(item.step)));

  if (draft === null) {
    return wizard.state.status === 'error' ? (
      <PageError message={describeError(wizard.state.error)} onRetry={wizard.reload} />
    ) : (
      <PageLoading label="Loading the campaign…" />
    );
  }

  const readOnly = !canEdit || draft.status === 'submitted';
  const index = EDITABLE.findIndex((item) => item.step === step);
  const current = EDITABLE[index] ?? WIZARD_STEPS[0];
  const saved = draft.steps[current.key];
  const next = EDITABLE[index + 1];

  const show = (target: EditableStep) => {
    setStep(target);
    // Kept in the address, so a reload opens the same step.
    window.history.replaceState(null, '', `?step=${target}`);
    // Keyboard and screen-reader users land on the new step; the page scrolls to it.
    requestAnimationFrame(() => formRef.current?.focus());
  };
  /** Changes are saved on the way out; when that fails the step stays open with the reason. */
  const goTo = async (target: EditableStep) => {
    if (saving || target === step) return;
    if (!readOnly && isDirty(step) && (await wizard.save(step)) === null) return;
    show(target);
  };
  const onNext = async () => {
    if (!readOnly) {
      setTried((all) => new Set(all).add(step));
      // Also without changes: saving an untouched step marks what is still missing.
      const answer = isDirty(step) || saved.savedAt === null ? await wizard.save(step) : draft;
      if (answer === null || answer.steps[current.key].status !== 'valid') return;
    }
    if (next !== undefined) show(next.step);
  };

  const showRequired = tried.has(step);
  const problems = {
    ...visibleIssues(saved.issues, edits[step], showRequired),
    ...failure?.problems,
  };
  const problemCount = Object.keys(problems).length;
  const shared = {
    draft,
    problems,
    warnings: visibleIssues(saved.warnings, edits[step], true),
    readOnly,
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={draft.steps.campaign.data.name ?? 'New campaign'}
        description="A draft: nothing is on Facebook, and nothing is spent, until it is published."
      />
      <AdAccountLine adAccount={draft.adAccount} />
      {readOnly && (
        <p className="rounded-md bg-brand-tint p-3 text-body text-brand-fg">
          {draft.status === 'submitted'
            ? 'This campaign was submitted, so it can no longer be changed here.'
            : 'You can look at this campaign. Ask an Owner, Admin or Editor to change it.'}
        </p>
      )}
      <StepList draft={draft} step={step} onOpen={(target) => void goTo(target)} />

      <form
        ref={formRef}
        tabIndex={-1}
        noValidate
        aria-label={current.label}
        className="flex min-w-0 scroll-mt-16 flex-col gap-4 outline-none"
        onSubmit={(event) => {
          event.preventDefault();
          void onNext();
        }}
      >
        {/* One switch for every control of a step nobody may change. */}
        <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-4">
          <legend className="sr-only">{current.label}</legend>
          {step === 'campaign' && (
            <CampaignStep
              {...shared}
              edits={edits.campaign}
              onEdit={(part) => {
                wizard.edit('campaign', part);
              }}
            />
          )}
          {step === 'ad_set' && (
            <AdSetStep
              {...shared}
              edits={edits.ad_set}
              onEdit={(part) => {
                wizard.edit('ad_set', part);
              }}
            />
          )}
        </fieldset>

        {failure !== null ? (
          <p role="alert" className="text-body text-danger-fg">
            {failure.message}
          </p>
        ) : (
          showRequired &&
          problemCount > 0 && (
            <p role="alert" className="text-body text-danger-fg">
              Saved.{' '}
              {problemCount === 1
                ? 'One thing in this step still needs your attention.'
                : `${String(problemCount)} things in this step still need your attention.`}{' '}
              You can also open another step and finish this one later.
            </p>
          )
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!readOnly && (
            <>
              <p role="status" className="mr-auto text-body text-fg-subtle">
                {saving
                  ? 'Saving…'
                  : isDirty(step)
                    ? 'Not saved yet'
                    : saved.savedAt !== null && 'Saved'}
              </p>
              {isDirty(step) && (
                <>
                  <Button
                    variant="subtle"
                    disabled={saving}
                    onClick={() => {
                      wizard.discard(step);
                    }}
                  >
                    Undo changes
                  </Button>
                  <Button disabled={saving} onClick={() => void wizard.save(step)}>
                    Save
                  </Button>
                </>
              )}
            </>
          )}
          {(next !== undefined || !readOnly) && (
            <Button type="submit" variant="primary" disabled={saving}>
              {next === undefined ? 'Save and check' : 'Next'}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}

function AdAccountLine({ adAccount }: { adAccount: CampaignDraft['adAccount'] }) {
  const { name, externalId, currency, timezone, warnings } = adAccount;
  return (
    <p className="text-body text-fg-muted">
      Ad account: <span className="font-semibold text-fg">{name}</span> ({externalId}).
      {warnings.length > 0 && (
        <span className="text-warning-fg">
          {' '}
          It uses{' '}
          {[
            ...(warnings.includes('currency_mismatch') ? [`the currency ${currency}`] : []),
            ...(warnings.includes('timezone_mismatch') ? [`the time zone ${timezone}`] : []),
          ].join(' and ')}
          , not the one of your business.
        </span>
      )}
    </p>
  );
}

function StepList({
  draft,
  step,
  onOpen,
}: {
  draft: CampaignDraft;
  step: EditableStep;
  onOpen: (step: EditableStep) => void;
}) {
  return (
    <nav aria-label="Campaign steps">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {WIZARD_STEPS.map((item, index) => {
          const badge = STEP_BADGES[draft.steps[item.key]?.status ?? 'not_started'];
          const title = `${String(index + 1)}. ${item.label}`;
          const box = 'flex h-full w-full flex-col items-start gap-1.5 rounded-lg border p-3';
          return (
            <li key={item.step}>
              {item.edit ? (
                <button
                  type="button"
                  aria-current={item.step === step ? 'step' : undefined}
                  className={cx(
                    box,
                    'text-start',
                    item.step === step
                      ? 'border-brand bg-brand-tint'
                      : 'border-stroke-strong bg-surface hover:border-stroke-hover',
                  )}
                  onClick={() => {
                    onOpen(item.step);
                  }}
                >
                  <span className="text-body font-semibold text-fg">{title}</span>
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                </button>
              ) : (
                <span className={cx(box, 'border-stroke bg-surface-subtle')}>
                  <span className="text-body text-fg-subtle">{title}</span>
                  <Badge>Soon</Badge>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
