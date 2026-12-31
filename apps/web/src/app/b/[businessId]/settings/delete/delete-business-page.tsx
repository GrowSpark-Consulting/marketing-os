'use client';

import { hasPermission } from '@marketing-os/contracts';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useRef, useState, type SubmitEvent } from 'react';
import { AiMessage } from '@/components/ai/ai-message';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { TextField } from '@/components/ui/text-field';
import { createBusinessDeletionEndpoints } from '@/lib/api/endpoints-business-deletion';
import { describeServerRefusal, needsReverification } from '@/lib/api/errors';
import {
  isReverificationCancelled,
  newIdempotencyKey,
  useApiData,
  useEndpoints,
  useReverifiedAction,
} from '@/lib/api/hooks';

/** Where the state of a deletion is: outside /b/{businessId}, because everything below that is locked. */
export const deletionPath = (businessId: string) => `/businesses/${businessId}/deletion` as Route;

/** An Owner asks for the deletion of the whole business (V1 plan 9.6; D36): what happens, the name typed, a recent sign-in. */
export function DeleteBusinessPage() {
  const { business } = useBusiness();
  const api = useEndpoints(createBusinessDeletionEndpoints);
  const { state, reload } = useApiData(`deletion:${business.id}`, (signal) =>
    api.getDeletion(business.id, signal),
  );
  return (
    <>
      <PageHeader
        title="Delete this business"
        description="Removes the business and everything in it, for every member."
      />
      {!hasPermission(business.role, 'business.owner') ? (
        <Card>
          <p className="text-body text-fg">
            Only an Owner can delete a business. Ask an Owner if you think it should go.
          </p>
        </Card>
      ) : state.status === 'loading' ? (
        <PageLoading />
      ) : state.status === 'error' ? (
        <PageError message={describeServerRefusal(state.error)} onRetry={reload} />
      ) : (
        <DeleteForm graceDays={state.data.graceDays} />
      )}
    </>
  );
}

function DeleteForm({ graceDays }: { graceDays: number }) {
  const { business } = useBusiness();
  const api = useEndpoints(createBusinessDeletionEndpoints);
  const schedule = useReverifiedAction(api.scheduleDeletion);
  const router = useRouter();
  // One key for this visit: a second try after a lost answer is the same request.
  const key = useRef<string | null>(null);
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = typed.trim() === business.name.trim();
  const days = `${String(graceDays)} ${graceDays === 1 ? 'day' : 'days'}`;

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matches || pending) return;
    setPending(true);
    setError(null);
    try {
      key.current ??= newIdempotencyKey();
      await schedule(business.id, key.current);
      router.push(deletionPath(business.id));
    } catch (caught) {
      setError(
        isReverificationCancelled(caught) || needsReverification(caught)
          ? 'Nothing was deleted. To delete the business, confirm that it is you.'
          : describeServerRefusal(caught),
      );
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader title="What happens" />
      <AiMessage tone="danger" title="All ads will be paused and Facebook disconnected">
        If Facebook can’t be reached, check Ads Manager yourself.
      </AiMessage>
      <ul className="mt-4 flex list-disc flex-col gap-1 ps-5 text-body text-fg">
        <li>The business is locked at once, for every member. Nothing is sent or published any more.</li>
        <li>
          After {days} everything is deleted for good: contacts, campaigns, files, settings and
          history. Nobody can bring it back then, not even our team.
        </li>
        <li>
          Until then any Owner can cancel. The ads stay paused after a cancel, and Facebook has to be
          connected again.
        </li>
        <li>If you need your contacts, export them first.</li>
      </ul>
      <form
        noValidate
        className="mt-5 flex flex-col items-start gap-4"
        onSubmit={(event) => void onSubmit(event)}
      >
        <TextField
          label={`Type the name of the business to confirm: ${business.name}`}
          className="w-full sm:max-w-md"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          disabled={pending}
          hint="You may be asked to sign in again."
          onChange={(event) => {
            setTyped(event.target.value);
          }}
        />
        {error !== null && (
          <p role="alert" className="text-body text-danger-fg">
            {error}
          </p>
        )}
        <Button type="submit" variant="danger" disabled={!matches || pending}>
          {pending ? 'Scheduling…' : `Delete in ${days}`}
        </Button>
      </form>
    </Card>
  );
}
