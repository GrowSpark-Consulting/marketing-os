'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon } from '@/components/ui/icons';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { describeError } from '@/lib/api/errors';
import { useApi, useApiData } from '@/lib/api/hooks';
import { formatDate } from '@/lib/format';

/**
 * The heavy-task credit notices the signed-in member turned off with "Don't remind me for this
 * task" (GET …/ai/reminders), each with "Remind me again" (DELETE …/ai/reminders/{task}). The
 * choice is saved per member, per business, so it follows the member to other devices.
 *
 * `canChange`: the role may change the choice (drafts.write: Owner, Admin, Editor). The API checks
 * it again.
 */
export function AiRemindersCard({
  businessId,
  business,
  canChange,
  className,
}: {
  businessId: string;
  business: { locale: string; timezone: string };
  canChange: boolean;
  className?: string | undefined;
}) {
  const api = useApi();
  const toast = useToast();
  const reminders = useApiData(`ai-reminders:${businessId}`, (signal) =>
    api.listAiReminders(businessId, signal),
  );
  const [pendingTask, setPendingTask] = useState<string | null>(null);

  async function remindAgain(task: string, label: string) {
    if (pendingTask !== null) return;
    setPendingTask(task);
    try {
      await api.unmuteAiReminder(businessId, task);
      toast.show({
        title: `You will see the credit notice for ${label} again`,
        variant: 'success',
      });
      reminders.reload();
    } catch (error) {
      toast.show({
        title: 'The notice could not be turned back on',
        description: describeError(error),
        variant: 'danger',
      });
    } finally {
      setPendingTask(null);
    }
  }

  const state = reminders.state;
  return (
    <Card className={className}>
      <CardHeader
        title="AI credit notices"
        description="Heavy AI tasks show their credit estimate before they run. These are the tasks you chose not to be reminded about."
      />

      {state.status === 'loading' && (
        <SkeletonGroup label="Loading AI credit notices…">
          <SkeletonText lines={2} />
        </SkeletonGroup>
      )}

      {state.status === 'error' && (
        <EmptyState
          className="py-6"
          icon={<ErrorIcon />}
          title="These settings could not be loaded"
          description={describeError(state.error)}
          action={<Button onClick={reminders.reload}>Try again</Button>}
        />
      )}

      {state.status === 'success' &&
        (state.data.data.length === 0 ? (
          <p className="text-body text-fg-subtle">
            You see the credit notice for every heavy AI task.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-stroke">
            {state.data.data.map((reminder) => (
              <li
                key={reminder.task}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="text-body font-semibold text-fg">{reminder.taskLabel}</p>
                  <p className="text-caption text-fg-subtle">
                    Turned off {formatDate(reminder.createdAt, business)}
                  </p>
                </div>
                {canChange && (
                  <Button
                    size="sm"
                    disabled={pendingTask !== null}
                    aria-busy={pendingTask === reminder.task ? true : undefined}
                    onClick={() => {
                      void remindAgain(reminder.task, reminder.taskLabel);
                    }}
                  >
                    Remind me again
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ))}
    </Card>
  );
}
