import { EmptyState } from '@/components/ui/empty-state';
import { ActivityIcon } from '@/components/ui/icons';
import { formatDateTime } from '@/lib/format';
import type { TimelineEvent } from './contact-model';

export type ContactTimelineProps = {
  events: readonly TimelineEvent[];
  business: { locale: string; timezone: string };
  hasMore?: boolean | undefined;
  loadingMore?: boolean | undefined;
  onLoadMore?: (() => void) | undefined;
  /** Older events, or the latest ones after a change, could not be read. */
  error?: string | null | undefined;
};

/**
 * The contact's timeline (V1 plan 9.1): every lead, form, message, status and consent change on
 * one line each, newest first. The order is the server's: events arrive sorted and are not
 * re-sorted here, so a page of older events can be appended below.
 */
export function ContactTimeline({
  events,
  business,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  error = null,
}: ContactTimelineProps) {
  if (events.length === 0) {
    return (
      <EmptyState
        icon={<ActivityIcon />}
        title="Nothing on the timeline yet"
        description="Forms, messages and status changes for this contact will appear here."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col">
        {events.map((event) => (
          <li
            key={event.id}
            className="relative border-s-2 border-stroke ps-4 pb-4 last:pb-0 before:absolute before:-start-[5px] before:top-1.5 before:size-2 before:rounded-full before:bg-brand"
          >
            <p className="text-body text-fg">{event.summary}</p>
            {event.detail && <p className="mt-0.5 text-small text-fg-muted">{event.detail}</p>}
            {event.answers !== undefined && (
              <dl className="mt-1 flex flex-col gap-1 text-small">
                {event.answers.map(({ question, answer }, index) => (
                  // Two questions of a form may have the same text.
                  <div key={index}>
                    <dt className="text-fg-subtle">{question}</dt>
                    <dd className="wrap-anywhere whitespace-pre-line text-fg">{answer}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-0.5 text-caption text-fg-subtle">
              <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt, business)}</time>
              {event.actorLabel && <> · {event.actorLabel}</>}
            </p>
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="text-caption text-danger-fg">
          {error}
        </p>
      )}
      {hasMore && onLoadMore && (
        <div>
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="text-body font-semibold text-brand hover:underline disabled:text-fg-disabled"
          >
            {loadingMore ? 'Loading older events…' : 'Show older events'}
          </button>
        </div>
      )}
    </div>
  );
}
