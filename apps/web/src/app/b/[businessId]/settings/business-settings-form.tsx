'use client';

import {
  hasPermission,
  updateBusinessRequestSchema,
  type BusinessResponse,
  type UpdateBusinessRequest,
} from '@marketing-os/contracts';
import { useState, type SubmitEvent } from 'react';
import { AiRemindersCard } from '@/components/ai/ai-reminders-card';
import { AiTestCard } from '@/components/ai/ai-test-card';
import { useBusiness } from '@/components/business/business-context';
import {
  BusinessFields,
  fieldErrors,
  type BusinessFormErrors,
  type BusinessFormValues,
} from '@/components/business/business-fields';
import { LeadResponseCard } from '@/components/leads/lead-response-card';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';
import { ROLE_LABELS } from '@/lib/format';

function valuesOf(business: BusinessResponse): BusinessFormValues {
  return {
    name: business.name,
    timezone: business.timezone,
    currency: business.currency,
    locale: business.locale,
  };
}

/** Only the fields that changed (PATCH needs at least one). */
function changes(from: BusinessFormValues, to: BusinessFormValues): UpdateBusinessRequest {
  const body: UpdateBusinessRequest = {};
  if (to.name.trim() !== from.name) body.name = to.name;
  if (to.timezone !== from.timezone) body.timezone = to.timezone;
  if (to.currency !== from.currency) body.currency = to.currency;
  if (to.locale !== from.locale) body.locale = to.locale;
  return body;
}

function SettingsForm({ business, onSaved }: { business: BusinessResponse; onSaved: () => void }) {
  const api = useApi();
  const toast = useToast();
  const initial = valuesOf(business);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<BusinessFormErrors>({});
  const [pending, setPending] = useState(false);
  const canEdit = hasPermission(business.role, 'business.settings');
  const body = changes(initial, values);
  const dirty = Object.keys(body).length > 0;

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !dirty) return;
    const parsed = updateBusinessRequestSchema.safeParse(body);
    if (!parsed.success) {
      const next = fieldErrors<keyof BusinessFormValues>(parsed.error.issues);
      if (next.name) next.name = 'Enter a business name (up to 100 characters).';
      setErrors(next);
      return;
    }
    setErrors({});
    setPending(true);
    try {
      await api.updateBusiness(business.id, parsed.data);
      toast.show({ title: 'Settings saved', variant: 'success' });
      onSaved();
    } catch (error) {
      toast.show({
        title: 'Settings were not saved',
        description: describeError(error),
        variant: 'danger',
      });
      setPending(false);
    }
  }

  return (
    <Card>
      {!canEdit && (
        <p className="mb-4 rounded-md bg-surface-subtle px-3 py-2 text-small text-fg-muted">
          Your role here is {ROLE_LABELS[business.role]}. Only Owners and Admins can change these
          settings.
        </p>
      )}
      <form noValidate onSubmit={(event) => void onSubmit(event)}>
        <BusinessFields
          values={values}
          errors={errors}
          disabled={!canEdit || pending}
          onChange={setValues}
        />
        {canEdit && (
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button
              disabled={!dirty || pending}
              onClick={() => {
                setValues(initial);
                setErrors({});
              }}
            >
              Discard changes
            </Button>
            <Button type="submit" variant="primary" disabled={!dirty || pending}>
              {pending ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

/**
 * Business settings (Frontend Plan, day 5): name, timezone, currency, locale (Owner and Admin).
 * Below: how new leads are answered (Week 8, D44; Owner and Admin change it), the AI credit
 * notices the member turned off (every role sees their own; Viewers cannot
 * change them) and the AI test (Owner and Admin, Week 1 day 5).
 */
export function BusinessSettingsForm() {
  const { business, reload } = useBusiness();
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Business settings"
        description="How this business appears and is measured."
      />
      {/* A saved change reloads the business; the key resets the form to the saved values. */}
      <SettingsForm key={business.updatedAt} business={business} onSaved={reload} />
      <LeadResponseCard
        businessId={business.id}
        canChange={hasPermission(business.role, 'business.settings')}
        className="mt-6"
      />
      <AiRemindersCard
        businessId={business.id}
        business={business}
        canChange={hasPermission(business.role, 'drafts.write')}
        className="mt-6"
      />
      {hasPermission(business.role, 'business.settings') && (
        <AiTestCard businessId={business.id} locale={business.locale} className="mt-6" />
      )}
    </div>
  );
}
