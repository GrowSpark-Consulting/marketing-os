import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { AiMessage } from './ai-message';

/**
 * Display-only AI availability state supplied by the parent.
 * No API polling, no frontend reactivation controls, and no invented recovery timelines.
 */
export type AiPausedStatus = 'loading' | 'active' | 'paused' | 'unavailable';

export type AiPausedBannerProps = {
  status: AiPausedStatus;
  unavailableMessage?: string | undefined;
  className?: string | undefined;
};

/**
 * Displays the server-reported AI paused banner (V1 plan 9.8).
 * Renders nothing when `status === 'active'`, a skeleton while loading, and a non-dismissible
 * notice when paused or unavailable.
 */
export function AiPausedBanner({ status, unavailableMessage, className }: AiPausedBannerProps) {
  if (status === 'active') return null;

  if (status === 'loading') {
    return (
      <SkeletonGroup label="Checking AI availability…" className={className}>
        <Skeleton className="h-14 w-full rounded-md" />
      </SkeletonGroup>
    );
  }

  if (status === 'unavailable') {
    return (
      <AiMessage
        tone="info"
        role="status"
        label="AI availability"
        title="AI availability could not be checked"
        className={className}
      >
        {unavailableMessage ?? 'AI status is temporarily unavailable. Try again shortly.'}
      </AiMessage>
    );
  }

  return (
    <AiMessage
      tone="warning"
      role="status"
      label="AI availability"
      title="AI is paused, our team has been notified"
      className={className}
    >
      AI features are paused for now, so AI drafts and AI tasks cannot start. There is nothing you
      need to change.
    </AiMessage>
  );
}
