'use client';

import {
  LEAD_FOLLOW_UP_HOURS,
  type LeadResponseSettings,
  type UpdateLeadResponseSettingsRequest,
} from '@marketing-os/contracts';
import { useState, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/choice';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon } from '@/components/ui/icons';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { createLeadResponseEndpoints } from '@/lib/api/endpoints-lead-response';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';

/** The contract's limits (leadReplyReturningSchema, leadFollowUpReminderSchema). */
const REPLY_MAX = 720;
const REMIND_MAX = 168;

/** What is in the fields: hours as typed. */
type Values = { replyAgain: string; remind: boolean; remindAfter: string; quietHours: boolean };
type Errors = Partial<Record<'replyAgain' | 'remindAfter', string>>;

const valuesOf = (settings: LeadResponseSettings): Values => ({
  replyAgain: String(settings.replyAgainAfterHours),
  remind: settings.remindAfterHours !== null,
  remindAfter: String(settings.remindAfterHours ?? LEAD_FOLLOW_UP_HOURS),
  quietHours: settings.quietHours,
});

/** Whole hours from `min` to `max`, or null. */
function hours(text: string, max: number): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value >= 1 && value <= max ? value : null;
}

/** Only what changed (the PATCH needs at least one), or the field errors. */
function changesOf(
  saved: LeadResponseSettings,
  values: Values,
): { body: UpdateLeadResponseSettingsRequest; errors: Errors } {
  const body: UpdateLeadResponseSettingsRequest = {};
  const errors: Errors = {};
  const replyAgain = hours(values.replyAgain, REPLY_MAX);
  if (replyAgain === null) errors.replyAgain = `Enter whole hours from 1 to ${String(REPLY_MAX)}.`;
  else if (replyAgain !== saved.replyAgainAfterHours) body.replyAgainAfterHours = replyAgain;
  if (values.remind) {
    const remindAfter = hours(values.remindAfter, REMIND_MAX);
    if (remindAfter === null) {
      errors.remindAfter = `Enter whole hours from 1 to ${String(REMIND_MAX)}.`;
    } else if (remindAfter !== saved.remindAfterHours) body.remindAfterHours = remindAfter;
  } else if (saved.remindAfterHours !== null) body.remindAfterHours = null;
  if (values.quietHours !== saved.quietHours) body.quietHours = values.quietHours;
  return { body, errors };
}

function SettingsForm({
  businessId,
  saved,
  canChange,
  onSaved,
}: {
  businessId: string;
  saved: LeadResponseSettings;
  canChange: boolean;
  onSaved: () => void;
}) {
  const api = useEndpoints(createLeadResponseEndpoints);
  const toast = useToast();
  const [values, setValues] = useState(() => valuesOf(saved));
  const [errors, setErrors] = useState<Errors>({});
  const [pending, setPending] = useState(false);
  const set = (part: Partial<Values>) => {
    setValues((current) => ({ ...current, ...part }));
  };
  const { body, errors: problems } = changesOf(saved, values);
  const dirty = Object.keys(body).length > 0 || Object.keys(problems).length > 0;
  const disabled = !canChange || pending;

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !dirty) return;
    setErrors(problems);
    if (Object.keys(problems).length > 0 || Object.keys(body).length === 0) return;
    setPending(true);
    try {
      await api.updateLeadResponseSettings(businessId, body);
      toast.show({ title: 'Lead settings saved', variant: 'success' });
      onSaved();
    } catch (error) {
      toast.show({
        title: 'Lead settings were not saved',
        description: describeError(error),
        variant: 'danger',
      });
      setPending(false);
    }
  }

  return (
    <form noValidate className="flex flex-col gap-5" onSubmit={(event) => void onSubmit(event)}>
      <TextField
        label="Hours between instant replies to the same person"
        type="number"
        inputMode="numeric"
        min={1}
        max={REPLY_MAX}
        className="sm:max-w-64"
        value={values.replyAgain}
        disabled={disabled}
        hint="Someone who sends a new enquiry sooner gets no second instant reply. Your team still hears about it."
        error={errors.replyAgain}
        onChange={(event) => {
          set({ replyAgain: event.target.value });
        }}
      />
      <div className="flex flex-col gap-3">
        <Checkbox
          label="Remind Owners and Admins about a lead that is still New"
          description="The reminder stops as soon as someone changes the lead's status."
          checked={values.remind}
          disabled={disabled}
          onChange={(remind) => {
            set({ remind });
          }}
        />
        {values.remind && (
          <TextField
            label="Remind after (hours)"
            type="number"
            inputMode="numeric"
            min={1}
            max={REMIND_MAX}
            className="ms-7 sm:max-w-64"
            value={values.remindAfter}
            disabled={disabled}
            hint={`From 1 to ${String(REMIND_MAX)} hours.`}
            error={errors.remindAfter}
            onChange={(event) => {
              set({ remindAfter: event.target.value });
            }}
          />
        )}
      </div>
      <Checkbox
        label="Hold reminders until you open"
        description="A reminder that would come while you are closed waits for your next opening time, from the opening hours in your Business Brain. The instant reply and the new lead alert never wait."
        checked={values.quietHours}
        disabled={disabled}
        onChange={(quietHours) => {
          set({ quietHours });
        }}
      />
      {canChange && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            disabled={!dirty || pending}
            onClick={() => {
              setValues(valuesOf(saved));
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
  );
}

/**
 * How new leads are answered (D44; Week 8 contract answers section 4): the instant reply to the same person, the team's
 * reminder of a lead that is still New, and quiet hours for that reminder. Every member sees it; `canChange` (Owner, Admin:
 * business.settings) may change it. The API checks the role again.
 */
export function LeadResponseCard({
  businessId,
  canChange,
  className,
}: {
  businessId: string;
  canChange: boolean;
  className?: string | undefined;
}) {
  const api = useEndpoints(createLeadResponseEndpoints);
  const settings = useApiData(`lead-response:${businessId}`, (signal) =>
    api.getLeadResponseSettings(businessId, signal),
  );
  const { state } = settings;
  return (
    <Card className={className}>
      <CardHeader
        title="New leads"
        description="When a lead comes in, Marketing OS sends an instant reply where WhatsApp or email can, and tells your team."
      />
      {!canChange && (
        <p className="mb-4 rounded-md bg-surface-subtle px-3 py-2 text-small text-fg-muted">
          Only Owners and Admins can change these settings.
        </p>
      )}
      {state.status === 'loading' && (
        <SkeletonGroup label="Loading lead settings…">
          <SkeletonText lines={3} />
        </SkeletonGroup>
      )}
      {state.status === 'error' && (
        <EmptyState
          className="py-6"
          icon={<ErrorIcon />}
          title="These settings could not be loaded"
          description={describeError(state.error)}
          action={<Button onClick={settings.reload}>Try again</Button>}
        />
      )}
      {state.status === 'success' && (
        <SettingsForm
          // A save reloads the settings; the key resets the fields to what was saved.
          key={JSON.stringify(state.data)}
          businessId={businessId}
          saved={state.data}
          canChange={canChange}
          onSaved={settings.reload}
        />
      )}
    </Card>
  );
}
