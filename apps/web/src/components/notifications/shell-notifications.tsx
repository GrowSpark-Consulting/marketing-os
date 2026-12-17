'use client';

import type { Notification } from '@marketing-os/contracts';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ui/toast';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';
import {
  NotificationBell,
  type NotificationBellState,
  type NotificationItem,
} from './notification-bell';

const POLL_INTERVAL_MS = 60_000;

/**
 * Validates that a notification link is a safe in-app path for this business
 * (`packages/contracts/src/shared/notifications.ts`).
 */
export function safeNotificationLink(link: string | null, businessId: string): string | null {
  if (!link) return null;
  const prefix = `/b/${businessId}/`;
  const exact = `/b/${businessId}`;
  if (link === exact || link.startsWith(prefix)) return link;
  return null;
}

function toNotificationItem(notification: Notification): NotificationItem {
  return {
    id: notification.id,
    title: notification.title,
    body: notification.body,
    read: notification.readAt !== null,
    createdAt: notification.createdAt,
  };
}

/**
 * Wired notification bell for BusinessFrame: polls unread count every 60s and on window focus,
 * loads the notification list, and marks items read (204, repeatable).
 */
export function ShellNotifications({
  businessId,
  business,
}: {
  businessId: string;
  business?: { locale: string; timezone: string } | null | undefined;
}) {
  const api = useApi();
  const router = useRouter();
  const { show: showToast } = useToast();

  const [unreadCount, setUnreadCount] = useState(0);
  const [rawItems, setRawItems] = useState<readonly Notification[]>([]);
  const [listStatus, setListStatus] = useState<'loading' | 'error' | 'success'>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [markingIds, setMarkingIds] = useState<string[]>([]);
  const [markingAll, setMarkingAll] = useState(false);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const result = await api.getUnreadNotificationCount(businessId);
      setUnreadCount(result.count);
    } catch {
      // Unread count polling fails silently; the panel shows errors when opened.
    }
  }, [api, businessId]);

  const loadNotifications = useCallback(async () => {
    setListStatus('loading');
    try {
      const [list, count] = await Promise.all([
        api.listNotifications(businessId, { limit: '20' }),
        api.getUnreadNotificationCount(businessId),
      ]);
      setRawItems(list.data);
      setUnreadCount(count.count);
      setListStatus('success');
    } catch (error) {
      setErrorMessage(describeError(error));
      setListStatus('error');
    }
  }, [api, businessId]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.listNotifications(businessId, { limit: '20' }),
      api.getUnreadNotificationCount(businessId),
    ])
      .then(([list, count]) => {
        if (cancelled) return;
        setRawItems(list.data);
        setUnreadCount(count.count);
        setListStatus('success');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setErrorMessage(describeError(error));
        setListStatus('error');
      });

    const interval = window.setInterval(() => {
      void refreshUnreadCount();
    }, POLL_INTERVAL_MS);

    const onFocus = () => {
      void refreshUnreadCount();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [api, businessId, refreshUnreadCount]);

  async function handleMarkAsRead(id: string) {
    if (markingIds.includes(id)) return;
    setMarkingIds((prev) => [...prev, id]);
    try {
      await api.markNotificationRead(businessId, id);
      setRawItems((prev) =>
        prev.map((item) =>
          item.id === id && item.readAt === null
            ? { ...item, readAt: new Date().toISOString() }
            : item,
        ),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (error) {
      showToast({ variant: 'danger', title: describeError(error) });
    } finally {
      setMarkingIds((prev) => prev.filter((item) => item !== id));
    }
  }

  async function handleMarkAllRead() {
    if (markingAll) return;
    setMarkingAll(true);
    try {
      await api.markAllNotificationsRead(businessId);
      const nowIso = new Date().toISOString();
      setRawItems((prev) => prev.map((item) => (item.readAt ? item : { ...item, readAt: nowIso })));
      setUnreadCount(0);
    } catch (error) {
      showToast({ variant: 'danger', title: describeError(error) });
    } finally {
      setMarkingAll(false);
    }
  }

  function handleOpenNotification(item: NotificationItem) {
    const raw = rawItems.find((entry) => entry.id === item.id);
    if (!raw) return;
    if (raw.readAt === null) {
      void handleMarkAsRead(raw.id);
    }
    const target = safeNotificationLink(raw.link, businessId);
    if (target) {
      // Dynamic in-app link validated against /b/{businessId}/...
      router.push(target as Parameters<typeof router.push>[0]);
    }
  }

  const bellState: NotificationBellState =
    listStatus === 'loading'
      ? { status: 'loading' }
      : listStatus === 'error'
        ? { status: 'error', message: errorMessage }
        : { status: 'success', items: rawItems.map(toNotificationItem) };

  return (
    <NotificationBell
      state={bellState}
      unreadCount={unreadCount}
      business={business}
      markingIds={markingIds}
      markingAll={markingAll}
      onOpenNotification={handleOpenNotification}
      onMarkAsRead={(id) => {
        void handleMarkAsRead(id);
      }}
      onMarkAllRead={() => {
        void handleMarkAllRead();
      }}
      onRetry={() => {
        void loadNotifications();
      }}
    />
  );
}
