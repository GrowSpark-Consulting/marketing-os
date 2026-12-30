'use client';

import { hasPermission, type DashboardActions } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Card } from '@/components/ui/card';
import { describeServerRefusal } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';
import { formatCredits, formatDateTime, formatNumber, formatPercent } from '@/lib/format';
import { LINK_CLASS } from './blocks';
import { activityText } from './model';

function Area({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <Card aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <h2 id={headingId} className="text-subtitle font-semibold text-fg">
        {title}
      </h2>
      {children}
    </Card>
  );
}

const ITEM = 'flex min-w-0 flex-col items-start gap-0.5 py-2 first:pt-0 last:pb-0';
const LIST = 'flex flex-col divide-y divide-stroke';
const NOTHING = 'text-body text-fg-muted';

/**
 * What needs somebody today. `quiet` (a new business): only the parts that have something in them. A Viewer sees everything; a link
 * is there only for who can do it.
 */
export function ActionArea({
  state,
  onRetry,
  quiet = false,
}: {
  state: DataState<DashboardActions>;
  onRetry: () => void;
  quiet?: boolean;
}) {
  const { business } = useBusiness();
  const { id, locale, role } = business;
  if (state.status === 'loading') {
    return quiet ? null : <PageLoading label="Loading what to do next…" />;
  }
  if (state.status === 'error') {
    return quiet ? null : (
      <PageError message={describeServerRefusal(state.error)} onRetry={onRetry} />
    );
  }
  const { nextSteps, approvals, alerts, activity, ai } = state.data;
  return (
    <>
      {(!quiet || nextSteps.length > 0) && (
        <Area title="What to do next">
          {nextSteps.length === 0 ? (
            <p className={NOTHING}>Nothing needs you right now.</p>
          ) : (
            <ul className={LIST}>
              {nextSteps.map((step) => (
                <li key={step.kind} className={ITEM}>
                  <p className="text-body font-semibold break-words text-fg">{step.title}</p>
                  <p className="text-caption break-words text-fg-muted">{step.detail}</p>
                  {hasPermission(role, step.permission) && (
                    <Link href={step.link as Route} className={LINK_CLASS}>
                      {step.linkLabel}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Area>
      )}
      {(!quiet || approvals.pending > 0) && (
        <Area title="Waiting for approval">
          {approvals.pending === 0 ? (
            <p className={NOTHING}>Nothing is waiting.</p>
          ) : (
            <>
              <ul className={LIST}>
                {approvals.items.map((item) => (
                  <li key={item.id} className={ITEM}>
                    <Link href={item.link as Route} className={`${LINK_CLASS} break-words`}>
                      {item.title}
                    </Link>
                    <p className="text-caption text-fg-muted">
                      Until {formatDateTime(item.expiresAt, business)}
                    </p>
                  </li>
                ))}
              </ul>
              <Link href={`/b/${id}/approvals` as Route} className={LINK_CLASS}>
                {approvals.pending === 1
                  ? 'Open the approval'
                  : `See all ${formatNumber(approvals.pending, locale)}`}
              </Link>
            </>
          )}
        </Area>
      )}
      {(!quiet || alerts.length > 0) && (
        <Area title="New alerts">
          {alerts.length === 0 ? (
            <p className={NOTHING}>You have read everything.</p>
          ) : (
            <ul className={LIST}>
              {alerts.map((alert) => (
                <li key={alert.id} className={ITEM}>
                  {alert.link === null ? (
                    <p className="text-body font-semibold break-words text-fg">{alert.title}</p>
                  ) : (
                    <Link href={alert.link as Route} className={`${LINK_CLASS} break-words`}>
                      {alert.title}
                    </Link>
                  )}
                  <p className="text-caption break-words text-fg-muted">{alert.body}</p>
                  <p className="text-caption text-fg-subtle">
                    {formatDateTime(alert.createdAt, business)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Area>
      )}
      {!quiet && (
        <Area title="Latest activity">
          <ul className={LIST}>
            {activity.map((entry) => (
              <li key={entry.id} className={ITEM}>
                <p className="text-body break-words text-fg">{activityText(entry.action)}</p>
                <p className="text-caption text-fg-muted">
                  {entry.actor.type === 'ai'
                    ? 'AI Assistant'
                    : (entry.actor.name ?? (entry.actor.type === 'system' ? 'System' : 'A member'))}
                  {' · '}
                  {formatDateTime(entry.createdAt, business)}
                </p>
              </li>
            ))}
          </ul>
          <Link href={`/b/${id}/activity` as Route} className={LINK_CLASS}>
            See all activity
          </Link>
        </Area>
      )}
      {!quiet && (
        <Area title="AI credits">
          <p className="text-body text-fg">
            {ai.paused
              ? 'AI is paused.'
              : `${formatCredits(ai.creditsUsed, locale)} of ${formatCredits(ai.allowanceCredits, locale)} used this month (${formatPercent(ai.percentUsed, locale)}).`}
          </p>
          <a href="#ai-usage" className={LINK_CLASS}>
            See what used them
          </a>
        </Area>
      )}
    </>
  );
}
