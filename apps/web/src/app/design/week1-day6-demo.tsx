'use client';

import { useState } from 'react';
import { ActivityLog, type ActivityItem } from '@/components/activity';
import { ApprovalsInbox, type ApprovalItem } from '@/components/approvals';
import { NotificationBell, type NotificationItem } from '@/components/notifications';

// SAMPLE DATA for design review only. No API calls or server mutations.
const SAMPLE_BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata' } as const;

const INITIAL_APPROVALS: readonly ApprovalItem[] = [
  {
    id: 'sample-apr-1',
    title: 'Publish website changes',
    summary: 'Update services section and clinic timings on the home page.',
    isPending: true,
    statusLabel: 'Pending',
    statusTone: 'warning',
    details: 'Changes 2 sections on / (Hero, Services).',
    requestedBy: 'Priya',
    createdAt: '2026-12-16T08:30:00.000Z',
  },
  {
    id: 'sample-apr-2',
    title: 'Send WhatsApp broadcast',
    summary: 'Holiday checkup reminder to 140 opted-in patients.',
    isPending: false,
    statusLabel: 'Approved',
    statusTone: 'success',
    requestedBy: 'Raja',
    createdAt: '2026-12-15T14:00:00.000Z',
  },
];

const INITIAL_NOTIFICATIONS: readonly NotificationItem[] = [
  {
    id: 'sample-not-1',
    title: 'Approval requested: Publish website changes',
    body: 'Open the Approvals inbox to review and decide.',
    read: false,
    createdAt: '2026-12-16T08:31:00.000Z',
  },
  {
    id: 'sample-not-2',
    title: 'Monthly AI usage reached 80%',
    read: true,
    createdAt: '2026-12-15T10:15:00.000Z',
  },
];

const SAMPLE_ACTIVITY: readonly ActivityItem[] = [
  {
    id: 'sample-act-1',
    actorLabel: 'AI Assistant',
    action: 'created draft copy for Website Hero',
    detail: 'Reason: user requested shorter headline.',
    createdAt: '2026-12-16T08:25:00.000Z',
  },
  {
    id: 'sample-act-2',
    actorLabel: 'Priya',
    action: 'invited a teammate',
    targetLabel: 'anita@sunrisedental.in',
    createdAt: '2026-12-15T11:10:00.000Z',
  },
];

export function Week1Day6Demo() {
  const [approvals, setApprovals] = useState<readonly ApprovalItem[]>(INITIAL_APPROVALS);
  const [notifications, setNotifications] =
    useState<readonly NotificationItem[]>(INITIAL_NOTIFICATIONS);
  const [filter, setFilter] = useState('');

  const unreadCount = notifications.filter((item) => !item.read).length;
  const visibleActivity =
    filter === 'ai'
      ? SAMPLE_ACTIVITY.filter((item) => item.actorLabel === 'AI Assistant')
      : SAMPLE_ACTIVITY;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-center justify-between gap-4 rounded-md border border-stroke bg-surface-subtle px-4 py-3">
        <p className="text-body text-fg-muted">
          Notification bell (sample shell header preview — no approval actions inside notifications)
        </p>
        <NotificationBell
          state={{ status: 'success', items: notifications }}
          unreadCount={unreadCount}
          business={SAMPLE_BUSINESS}
          onMarkAsRead={(id) => {
            setNotifications((prev) =>
              prev.map((item) => (item.id === id ? { ...item, read: true } : item)),
            );
          }}
        />
      </div>

      <ApprovalsInbox
        state={{ status: 'success', items: approvals }}
        business={SAMPLE_BUSINESS}
        requireRejectNote
        onApprove={(id) => {
          setApprovals((prev) =>
            prev.map((item) =>
              item.id === id
                ? { ...item, isPending: false, statusLabel: 'Approved', statusTone: 'success' }
                : item,
            ),
          );
        }}
        onReject={(id, note) => {
          setApprovals((prev) =>
            prev.map((item) =>
              item.id === id
                ? {
                    ...item,
                    isPending: false,
                    statusLabel: 'Rejected',
                    statusTone: 'danger',
                    details: `Rejection note: ${note}`,
                  }
                : item,
            ),
          );
        }}
      />

      <ActivityLog
        state={{ status: 'success', items: visibleActivity }}
        business={SAMPLE_BUSINESS}
        filters={[
          { value: '', label: 'All activity' },
          { value: 'ai', label: 'AI actions' },
        ]}
        selectedFilter={filter}
        onFilterChange={setFilter}
      />
    </div>
  );
}
