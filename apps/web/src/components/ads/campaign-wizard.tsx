'use client';

import type { AdCopy, AudienceSuggestions, CampaignDraft } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { LeadFormCreator } from '@/components/leads';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { cx } from '@/lib/cx';
import type { EditableStep } from '@/lib/api/endpoints-campaigns';
import { describeError } from '@/lib/api/errors';
import { AdSetStep } from './ad-set-step';
import { AdStep } from './ad-step';
import {
  EDIT_STEPS,
  SPEND_LIMIT_ID,
  STEP_BADGES,
  visibleIssues,
  type OpenStep,
} from './campaign-model';
import { CampaignStep } from './campaign-step';
import { LaunchChecklist } from './launch-checklist';
import { LeadCollectionStep } from './lead-collection-step';
import type { StepProps } from './step-props';
import { useCampaignDraft, useUnsavedWarning } from './use-campaign-draft';

export type CampaignWizardProps = {
  businessId: string;
  draftId: string;
  initialStep: OpenStep;
  /** Owner, Admin and Editor (`drafts.write`). */
  canEdit: boolean;
  /** An Editor's submit waits for an Owner or Admin. */
  needsApproval: boolean;
};

/** The campaign wizard: one step at a time, each saved on its own (V1 plan 3.1). */
export function CampaignWizard({
  businessId,
  draftId,
  initialStep,
  canEdit,
  needsApproval,
}: CampaignWizardProps) {
  const wizard = useCampaignDraft(businessId, draftId);
  const { draft, edits, saving } = wizard;
  const [step, setStep] = useState<OpenStep>(initialStep);
  /** Steps where "Next" was pressed: empty fields are marked from then on, not while typing. */
  const [tried, setTried] = useState<ReadonlySet<EditableStep>>(new Set());
  // The AI's answers stay while other steps are open: they were paid for.
  const [copy, setCopy] = useState<AdCopy | null>(null);
  const [suggestions, setSuggestions] = useState<AudienceSuggestions | null>(null);
  const [makingForm, setMakingForm] = useState(false);
  const [formsVersion, setFormsVersion] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const isDirty = (of: EditableStep) => Object.keys(edits[of]).length > 0;
  useUnsavedWarning(EDIT_STEPS.some((item) => isDirty(item.step)));

  if (draft === null) {
    return wizard.state.status === 'error' ? (
      <PageError message={describeError(wizard.state.error)} onRetry={wizard.reload} />
    ) : (
      <PageLoading label="Loading the campaign…" />
    );
  }

  const readOnly = !canEdit || draft.status === 'submitted';
  const index = EDIT_STEPS.findIndex((item) => item.step === step);
  /** Undefined on the review, which has nothing to fill in. */
  const current = EDIT_STEPS[index];

  const show = (target: OpenStep, focusId?: string) => {
    setStep(target);
    wizard.clearFailure();
    // Kept in the address, so a reload opens the same step.
    window.history.replaceState(null, '', `?step=${target}`);
    // The checklist also depends on Connected accounts and the spend limit, which may have changed.
    // When this fails, "Check again" says why.
    if (target === 'review') void wizard.refresh().catch(() => undefined);
    // Keyboard and screen-reader users land on the new step; the page scrolls to it.
    requestAnimationFrame(() => {
      const place = focusId === undefined ? null : document.getElementById(focusId);
      (place ?? panelRef.current)?.focus();
    });
  };
  /** Changes are saved on the way out; when that fails the step stays open with the reason. */
  const goTo = async (target: OpenStep) => {
    if (saving || target === step) return;
    if (current !== undefined && !readOnly && isDirty(current.step)) {
      if ((await wizard.save(current.step)) === null) return;
    }
    show(target);
  };
  const onNext = async () => {
    if (current === undefined) return;
    if (!readOnly) {
      setTried((all) => new Set(all).add(current.step));
      // Also without changes: saving an untouched step marks what is still missing.
      const started = (draft.steps[current.key]?.savedAt ?? null) !== null;
      const answer = isDirty(current.step) || !started ? await wizard.save(current.step) : draft;
      if (answer?.steps[current.key]?.status !== 'valid') return;
    }
    show(EDIT_STEPS[index + 1]?.step ?? 'review');
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={draft.steps.campaign.data.name ?? 'New campaign'}
        description={
          draft.status === 'submitted'
            ? 'This is what was submitted.'
            : 'A draft: nothing is on Facebook, and nothing is spent, until it is published.'
        }
      />
      <AdAccountLine adAccount={draft.adAccount} />
      {readOnly && (
        <p className="rounded-md bg-brand-tint p-3 text-body text-brand-fg">
          {draft.status === 'submitted'
            ? 'This campaign was submitted, so it can no longer be changed here.'
            : 'You can look at this campaign. Ask an Owner, Admin or Editor to change it.'}
          {draft.status === 'submitted' && typeof draft.campaignId === 'string' && (
            <>
              {' '}
              <Link
                href={`/b/${businessId}/ads/campaigns/${draft.campaignId}` as Route}
                className="font-semibold underline"
              >
                See how it is going
              </Link>
            </>
          )}
        </p>
      )}
      <StepList draft={draft} step={step} onOpen={(target) => void goTo(target)} />

      <div
        ref={panelRef}
        tabIndex={-1}
        role="group"
        aria-label={current?.label ?? 'Review'}
        className="flex min-w-0 scroll-mt-16 flex-col gap-4 outline-none"
      >
        {current === undefined ? (
          <LaunchChecklist
            businessId={businessId}
            draft={draft}
            canEdit={!readOnly}
            needsApproval={needsApproval}
            onReread={wizard.reread}
            checking={saving}
            error={wizard.failure?.message ?? null}
            onCheckAgain={() => void wizard.recheck()}
            onOpenStep={(target) => void goTo(target)}
            onOpenSpendLimit={() => {
              show('ad_set', SPEND_LIMIT_ID);
            }}
          />
        ) : (
          <StepForm
            step={current}
            draft={draft}
            wizard={wizard}
            readOnly={readOnly}
            showRequired={tried.has(current.step)}
            onNext={() => void onNext()}
          >
            {(shared) => {
              switch (current.step) {
                case 'campaign':
                  return (
                    <CampaignStep
                      {...shared}
                      edits={edits.campaign}
                      onEdit={(part) => {
                        wizard.edit('campaign', part);
                      }}
                    />
                  );
                case 'ad_set':
                  return (
                    <AdSetStep
                      {...shared}
                      edits={edits.ad_set}
                      onEdit={(part) => {
                        wizard.edit('ad_set', part);
                      }}
                      suggestions={suggestions}
                      onSuggestions={setSuggestions}
                      onSaveNow={async (body) => (await wizard.saveBody('ad_set', body)) !== null}
                      onRefresh={wizard.refresh}
                    />
                  );
                case 'ad':
                  return (
                    <AdStep
                      {...shared}
                      edits={edits.ad}
                      onEdit={(part) => {
                        wizard.edit('ad', part);
                      }}
                      copy={copy}
                      onCopy={setCopy}
                      onSave={async () => (await wizard.save('ad')) !== null}
                      onSaveNow={async (body) => (await wizard.saveBody('ad', body)) !== null}
                      onRefresh={wizard.refresh}
                    />
                  );
                case 'lead_collection':
                  return (
                    <LeadCollectionStep
                      {...shared}
                      edits={edits.lead_collection}
                      onEdit={(part) => {
                        wizard.edit('lead_collection', part);
                      }}
                      onNewForm={() => {
                        setMakingForm(true);
                      }}
                      formsVersion={formsVersion}
                    />
                  );
              }
            }}
          </StepForm>
        )}
      </div>

      {/* Beside the step's form, not in it: the builder is a form of its own. */}
      <Modal
        open={makingForm}
        onOpenChange={setMakingForm}
        closeOnBackdropClick={false}
        size="lg"
        title="New lead form"
        description="It is made on your Facebook Page, and chosen for this campaign."
      >
        <LeadFormCreator
          businessId={businessId}
          onCreated={(form) => {
            wizard.edit('lead_collection', {
              leadForm: {
                id: form.id,
                name: form.name,
                pageExternalId: form.page.externalId,
                privacyPolicyUrl: form.privacyPolicy?.url ?? null,
              },
            });
            setFormsVersion((version) => version + 1);
            setMakingForm(false);
          }}
          onCancel={() => {
            setMakingForm(false);
          }}
        />
      </Modal>
    </div>
  );
}

type Shared = Pick<
  StepProps<EditableStep>,
  'draft' | 'problems' | 'warnings' | 'readOnly' | 'saving'
>;

/** One step's fields with its problems, how saving goes, and "Next". */
function StepForm({
  step,
  draft,
  wizard,
  readOnly,
  showRequired,
  onNext,
  children,
}: {
  step: (typeof EDIT_STEPS)[number];
  draft: CampaignDraft;
  wizard: ReturnType<typeof useCampaignDraft>;
  readOnly: boolean;
  showRequired: boolean;
  onNext: () => void;
  children: (shared: Shared) => ReactNode;
}) {
  const { saving, failure } = wizard;
  const edits = wizard.edits[step.step];
  const dirty = Object.keys(edits).length > 0;
  const saved = draft.steps[step.key];
  const problems = {
    ...visibleIssues(saved?.issues ?? [], edits, showRequired),
    ...failure?.problems,
  };
  const problemCount = Object.keys(problems).length;
  return (
    <form
      noValidate
      aria-label={step.label}
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onNext();
      }}
    >
      {/* One switch for every control of a step nobody may change. */}
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">{step.label}</legend>
        {children({
          draft,
          problems,
          warnings: visibleIssues(saved?.warnings ?? [], edits, true),
          readOnly,
          saving,
        })}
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
                ? 'landingPageUrl' in edits
                  ? 'Saving, and opening your page to see that it works. This can take about 10 seconds…'
                  : 'Saving…'
                : dirty
                  ? 'Not saved yet'
                  : (saved?.savedAt ?? null) !== null && 'Saved'}
            </p>
            {dirty && (
              <>
                <Button
                  variant="subtle"
                  disabled={saving}
                  onClick={() => {
                    wizard.discard(step.step);
                  }}
                >
                  Undo changes
                </Button>
                <Button disabled={saving} onClick={() => void wizard.save(step.step)}>
                  Save
                </Button>
              </>
            )}
          </>
        )}
        <Button type="submit" variant="primary" disabled={saving}>
          Next
        </Button>
      </div>
    </form>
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

/** The six steps of the V1 plan. Payment has no screen yet: the checklist says what is missing. */
function StepList({
  draft,
  step,
  onOpen,
}: {
  draft: CampaignDraft;
  step: OpenStep;
  onOpen: (step: OpenStep) => void;
}) {
  const box = 'flex h-full w-full flex-col items-start gap-1.5 rounded-lg border p-3';
  const button = (target: OpenStep, title: string, badge: { label: string; tone: BadgeTone }) => (
    <li key={target}>
      <button
        type="button"
        aria-current={target === step ? 'step' : undefined}
        className={cx(
          box,
          'text-start',
          target === step
            ? 'border-brand bg-brand-tint'
            : 'border-stroke-strong bg-surface hover:border-stroke-hover',
        )}
        onClick={() => {
          onOpen(target);
        }}
      >
        <span className="text-body font-semibold text-fg">{title}</span>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </button>
    </li>
  );
  return (
    <nav aria-label="Campaign steps">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {EDIT_STEPS.map((item, index) =>
          button(
            item.step,
            `${String(index + 1)}. ${item.label}`,
            STEP_BADGES[draft.steps[item.key]?.status ?? 'not_started'],
          ),
        )}
        <li>
          <span className={cx(box, 'border-stroke bg-surface-subtle')}>
            <span className="text-body text-fg-subtle">5. Payment</span>
            <Badge>Soon</Badge>
          </span>
        </li>
        {button(
          'review',
          '6. Review',
          draft.checklist?.ready === true
            ? { label: 'Nothing to fix', tone: 'success' }
            : { label: 'Things to fix', tone: 'warning' },
        )}
      </ol>
    </nav>
  );
}
