'use client';

import {
  DATA_DELETION_CODE_PATTERN,
  META_DATA_DELETION_STATUS_LABELS,
  META_DATA_DELETION_TEXT,
  type MetaDataDeletionStatus,
} from '@marketing-os/contracts';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { getMetaDataDeletionStatus } from '@/lib/api/endpoints-connections';
import { describeError, isNotFound } from '@/lib/api/errors';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string; canRetry: boolean }
  | { status: 'ready'; data: MetaDataDeletionStatus; code: string };

export function DataDeletionPage({ code }: { code: string | undefined }) {
  const validCode = code !== undefined && DATA_DELETION_CODE_PATTERN.test(code);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!validCode) return;
    const controller = new AbortController();
    getMetaDataDeletionStatus(code, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ status: 'ready', data, code });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState(
            isNotFound(error)
              ? {
                  status: 'error',
                  message: 'No request was found for this code. Check that the link is complete.',
                  canRetry: false,
                }
              : { status: 'error', message: describeError(error), canRetry: true },
          );
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [code, validCode, attempt]);

  const effectiveState = !validCode ? { status: 'missing_code' as const } : state;

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg items-center px-4 py-12">
      <Card className="flex w-full flex-col gap-4" aria-labelledby="data-deletion-title">
        <h1 id="data-deletion-title" className="text-subtitle font-semibold text-fg">
          Facebook data deletion status
        </h1>

        {effectiveState.status === 'missing_code' && (
          <p role="alert" className="text-body text-danger-fg">
            A valid confirmation code is required to check your data deletion request.
          </p>
        )}

        {effectiveState.status === 'loading' && (
          <SkeletonGroup label="Checking data deletion status…" className="flex flex-col gap-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </SkeletonGroup>
        )}

        {effectiveState.status === 'error' && (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-body text-danger-fg">
              {effectiveState.message}
            </p>
            {effectiveState.canRetry && (
              <Button
                size="sm"
                onClick={() => {
                  setState({ status: 'loading' });
                  setAttempt((count) => count + 1);
                }}
              >
                Try again
              </Button>
            )}
          </div>
        )}

        {effectiveState.status === 'ready' && (
          <div className="flex flex-col gap-3 text-body text-fg-muted">
            <p className="text-fg">{META_DATA_DELETION_TEXT.body}</p>
            <p className="font-medium text-fg">
              {META_DATA_DELETION_TEXT.statusLine
                .replace('{code}', effectiveState.code)
                .replace('{status}', META_DATA_DELETION_STATUS_LABELS[effectiveState.data.status])}
            </p>
            <p className="text-caption text-fg-subtle">
              {effectiveState.data.supportEmail
                ? META_DATA_DELETION_TEXT.contactLine.replace(
                    '{supportEmail}',
                    effectiveState.data.supportEmail,
                  )
                : META_DATA_DELETION_TEXT.contactLineWithoutEmail}
            </p>
          </div>
        )}
      </Card>
    </main>
  );
}
