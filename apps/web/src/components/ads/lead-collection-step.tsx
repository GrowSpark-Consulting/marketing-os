'use client';

import {
  AD_STEP_LIMITS,
  LEAD_METHOD_OPTIONS,
  type PublishedPageLink,
} from '@marketing-os/contracts';
import { useEffect, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { RadioGroup } from '@/components/ui/choice';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { createLeadFormsEndpoints } from '@/lib/api/endpoints-lead-forms';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { describeError } from '@/lib/api/errors';
import { useEndpoints, usePagedList } from '@/lib/api/hooks';
import { leadCollectionView } from './campaign-model';
import { CHECK_BADGES } from './launch-checklist';
import type { StepProps } from './step-props';

const FORMS_PAGE = 50;

export type LeadCollectionStepProps = StepProps<'lead_collection'> & {
  /** Opens the lead form builder. It is a form of its own, so the wizard shows it beside this one. */
  onNewForm: () => void;
  /** Goes up when a form was made: the list is read again. */
  formsVersion: number;
};

/** Step 4: where people leave their details. */
export function LeadCollectionStep(props: LeadCollectionStepProps) {
  const { draft, edits, onEdit, problems } = props;
  const view = leadCollectionView(draft, edits);
  const methods = draft.steps.leadCollection?.methods ?? [];
  const options = LEAD_METHOD_OPTIONS.flatMap(({ value, label }) => {
    const found = methods.find((item) => item.method === value);
    if (found === undefined) return [];
    return [
      {
        value,
        label,
        disabled: !found.available,
        ...(found.available ? {} : { description: 'Coming soon' }),
      },
    ];
  });
  return (
    <>
      <Card>
        <RadioGroup
          legend="How do people reach you?"
          value={view.method}
          error={problems.method}
          options={options}
          onChange={(method) => {
            onEdit({ method });
          }}
        />
      </Card>
      {view.method === 'instant_form' && <FormCard {...props} />}
      {view.method === 'landing_page' && <LandingPageCard {...props} />}
    </>
  );
}

function FormCard({
  draft,
  edits,
  onEdit,
  problems,
  readOnly,
  onNewForm,
  formsVersion,
}: LeadCollectionStepProps) {
  const { business } = useBusiness();
  const api = useEndpoints(createLeadFormsEndpoints);
  const { leadForm } = leadCollectionView(draft, edits);
  const more = usePendingAction();
  const list = usePagedList(
    `wizard-forms:${business.id}:${String(formsVersion)}`,
    (cursor, signal) =>
      api.listLeadForms(
        business.id,
        { limit: FORMS_PAGE, ...(cursor === undefined ? {} : { cursor }) },
        signal,
      ),
  );
  const forms = (list.state.status === 'success' ? list.state.data : []).filter(
    ({ status }) => status === 'active',
  );
  const page = forms.find(({ id }) => id === leadForm?.id)?.page.name;
  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Lead form"
        description="People fill it in without leaving Facebook or Instagram. Their answers arrive in Leads."
        actions={
          readOnly ? undefined : (
            <Button size="sm" onClick={onNewForm}>
              Make a new form
            </Button>
          )
        }
      />
      {list.state.status === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-danger-fg">
          {describeError(list.state.error)}
          <Button size="sm" onClick={list.reload}>
            Try again
          </Button>
        </div>
      )}
      <Select
        label="Form"
        required
        className="sm:max-w-md"
        placeholder={
          list.state.status === 'loading'
            ? 'Loading…'
            : forms.length === 0
              ? 'No active forms yet'
              : 'Choose a form'
        }
        value={leadForm?.id ?? ''}
        error={problems.leadForm ?? problems.leadFormId}
        hint={page === undefined ? undefined : `The ad is shown as the Facebook Page “${page}”.`}
        onChange={(event) => {
          const chosen = forms.find(({ id }) => id === event.target.value);
          if (chosen === undefined) return;
          onEdit({
            leadForm: {
              id: chosen.id,
              name: chosen.name,
              pageExternalId: chosen.page.externalId,
              privacyPolicyUrl: chosen.privacyPolicy?.url ?? null,
            },
          });
        }}
      >
        {/* The saved choice stays visible while the list loads, or when it can no longer be used. */}
        {leadForm !== null && !forms.some(({ id }) => id === leadForm.id) && (
          <option value={leadForm.id}>{leadForm.name}</option>
        )}
        {forms.map((form) => (
          <option key={form.id} value={form.id}>
            {form.name}
          </option>
        ))}
      </Select>
      {list.hasMore && (
        <Button
          size="sm"
          className="self-start"
          disabled={list.loadingMore}
          onClick={() => void more.run(list.loadMore)}
        >
          {list.loadingMore ? 'Loading…' : 'Load more forms'}
        </Button>
      )}
      {more.error !== null && (
        <p role="alert" className="text-body text-danger-fg">
          {more.error}
        </p>
      )}
    </Card>
  );
}

/**
 * Day 27: the landing and campaign pages of the business's live websites. Choosing one fills the address; our ads add their
 * UTM tags when they launch, so leads from the page's forms are traced to the campaign.
 */
function usePublishedOffers(): PublishedPageLink[] {
  const { business } = useBusiness();
  const api = useEndpoints(createWebsiteEndpoints);
  const [pages, setPages] = useState<PublishedPageLink[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    api
      .listPublishedPages(business.id, 'offers', controller.signal)
      .then((list) => {
        setPages(list.data);
      })
      .catch(() => {
        // Only a shortcut: the address can still be typed.
        setPages([]);
      });
    return () => {
      controller.abort();
    };
  }, [api, business.id]);
  return pages;
}

function LandingPageCard({ draft, edits, onEdit, problems }: LeadCollectionStepProps) {
  const { landingPageUrl } = leadCollectionView(draft, edits);
  const offers = usePublishedOffers();
  const chosen = offers.find((page) => page.url === landingPageUrl);
  // The server opened the saved address; its answer is an item of the checklist.
  const check =
    Object.keys(edits).length === 0
      ? draft.checklist?.items.find(({ key }) => key === 'landing_page')
      : undefined;
  return (
    <Card className="flex flex-col gap-3">
      {offers.length > 0 && (
        <Select
          label="A landing page of your website"
          hint="Or type the address of any page below."
          value={chosen?.url ?? ''}
          onChange={(event) => {
            if (event.target.value !== '') onEdit({ landingPageUrl: event.target.value });
          }}
        >
          <option value="">Choose a page</option>
          {offers.map((page) => (
            <option key={page.url} value={page.url}>
              {`${page.title} (${page.siteName})`}
            </option>
          ))}
        </Select>
      )}
      <TextField
        label="Address of the page"
        required
        type="url"
        inputMode="url"
        autoComplete="off"
        placeholder="https://"
        maxLength={AD_STEP_LIMITS.landingPageUrlMax}
        value={landingPageUrl}
        error={problems.landingPageUrl}
        hint="Saving opens the page once to see that it works. This can take about 10 seconds."
        onChange={(event) => {
          onEdit({ landingPageUrl: event.target.value });
        }}
      />
      {check !== undefined && landingPageUrl !== '' && (
        <p role="status" className="text-body text-fg-muted">
          <span className="font-semibold text-fg">{CHECK_BADGES[check.status].label}:</span>{' '}
          {check.reason} {check.nextStep}
        </p>
      )}
    </Card>
  );
}
