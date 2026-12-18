'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorIcon } from '@/components/ui/icons';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';

/** A page's first load: grey lines where the content will be. */
export function PageLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <Card>
      <SkeletonGroup label={label}>
        <SkeletonText lines={4} />
      </SkeletonGroup>
    </Card>
  );
}

/** A page that could not load: what went wrong and Try again. */
export function PageError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Card className="flex flex-col items-start gap-3">
      <p role="alert" className="flex items-start gap-2 text-body text-fg">
        <ErrorIcon className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
        {message}
      </p>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Card>
  );
}
