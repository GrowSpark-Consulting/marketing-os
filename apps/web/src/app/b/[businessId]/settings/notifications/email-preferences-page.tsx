'use client';

import { hasPermission, type NotificationPreferences } from '@marketing-os/contracts';
import { useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/choice';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { createNotificationPreferencesEndpoints } from '@/lib/api/endpoints-notification-preferences';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';

type Email = NotificationPreferences['email'];

/** Which emails I get from this business (D41). Each member decides for themselves; the app always shows everything. */
export function EmailPreferencesPage() {
  const { business } = useBusiness();
  const api = useEndpoints(createNotificationPreferencesEndpoints);
  const { state, reload } = useApiData(`notification-preferences:${business.id}`, (signal) =>
    api.getPreferences(business.id, signal),
  );
  return (
    <>
      <PageHeader
        title="My notifications"
        description={`What ${business.name} sends to your email. Only you see and change this.`}
      />
      {state.status === 'loading' && <PageLoading label="Loading your choices…" />}
      {state.status === 'error' && (
        <PageError message={describeError(state.error)} onRetry={reload} />
      )}
      {state.status === 'success' && <EmailChoices saved={state.data.email} />}
    </>
  );
}

function EmailChoices({ saved }: { saved: Email }) {
  const { business } = useBusiness();
  const api = useEndpoints(createNotificationPreferencesEndpoints);
  const toast = useToast();
  const [email, setEmail] = useState(saved);
  const [pending, setPending] = useState(false);
  const decides = hasPermission(business.role, 'approvals.decide');
  const isOwner = hasPermission(business.role, 'business.owner');

  /** Saved with the tap: nothing else on this page waits for it. */
  async function change(part: Partial<Email>) {
    const before = email;
    setEmail({ ...email, ...part });
    setPending(true);
    try {
      setEmail((await api.updatePreferences(business.id, { email: part })).email);
      toast.show({ title: 'Your choice is saved', variant: 'success' });
    } catch (error) {
      setEmail(before);
      toast.show({
        title: 'Your choice was not saved',
        description: describeError(error),
        variant: 'danger',
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader title="Send me an email when" />
        <div className="flex flex-col gap-2">
          <Checkbox
            label="Something waits for approval"
            description={
              decides
                ? 'How many items need an Owner or Admin.'
                : 'Only Owners and Admins get this email, because only they can approve.'
            }
            checked={decides && email.approvalsPending}
            disabled={!decides || pending}
            onChange={(approvalsPending) => void change({ approvalsPending })}
          />
          <Checkbox
            label="Something could not be sent or published"
            description="A broadcast or post that failed, when it concerns you."
            checked={email.failures}
            disabled={pending}
            onChange={(failures) => void change({ failures })}
          />
          {isOwner && (
            <Checkbox
              label="A connected account was added, changed or removed"
              description="Always on for Owners, to keep the business safe."
              checked
              disabled
              onChange={() => undefined}
            />
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="Good to know" />
        <ul className="flex list-disc flex-col gap-1 ps-5 text-body text-fg">
          <li>In the app you always see every notification, under the bell. That cannot be switched off.</li>
          <li>
            Nothing can be approved by email, and answering one does nothing. The link in it opens
            Marketing OS.
          </li>
        </ul>
      </Card>
    </div>
  );
}
