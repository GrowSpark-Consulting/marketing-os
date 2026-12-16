import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NotificationBell, type NotificationItem } from './notification-bell';

const items: readonly NotificationItem[] = [
  {
    id: 'n-1',
    title: 'New approval requested',
    body: 'Website publish is waiting for review.',
    read: false,
    createdAt: '2026-12-12T10:00:00.000Z',
  },
  {
    id: 'n-2',
    title: 'Team member joined',
    read: true,
    createdAt: '2026-12-11T09:00:00.000Z',
  },
];

describe('NotificationBell', () => {
  it('shows unread count on the trigger and opens the panel', async () => {
    const user = userEvent.setup();
    render(
      <NotificationBell
        state={{ status: 'success', items }}
        unreadCount={1}
        business={{ locale: 'en-IN', timezone: 'Asia/Kolkata' }}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Notifications (1 unread)' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const panel = screen.getByRole('region', { name: 'Notifications' });
    expect(panel.textContent).toContain('Unread');
    expect(panel.textContent).toContain('New approval requested');
    expect(panel.textContent).toContain('Team member joined');
  });

  it('calls onMarkAsRead only for unread items and prevents duplicate calls while marking', async () => {
    const user = userEvent.setup();
    const onMarkAsRead = vi.fn();
    const { rerender } = render(
      <NotificationBell
        state={{ status: 'success', items }}
        unreadCount={1}
        onMarkAsRead={onMarkAsRead}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Notifications (1 unread)' }));
    await user.click(screen.getByRole('button', { name: 'Mark read' }));
    expect(onMarkAsRead).toHaveBeenCalledExactlyOnceWith('n-1');

    rerender(
      <NotificationBell
        state={{ status: 'success', items }}
        unreadCount={1}
        markingIds={['n-1']}
        onMarkAsRead={onMarkAsRead}
      />,
    );
    const savingButton = screen.getByRole('button', { name: 'Saving…' });
    expect(savingButton).toHaveProperty('disabled', true);
    await user.click(savingButton);
    expect(onMarkAsRead).toHaveBeenCalledTimes(1);
  });

  it('calls onOpenNotification when a notification title is clicked', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <NotificationBell
        state={{ status: 'success', items }}
        unreadCount={1}
        onOpenNotification={onOpen}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Notifications (1 unread)' }));
    await user.click(screen.getByRole('button', { name: 'New approval requested' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(items[0]);
  });

  it('renders empty, loading, and error states inside the panel', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<NotificationBell state={{ status: 'loading' }} unreadCount={0} />);

    await user.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');

    rerender(<NotificationBell state={{ status: 'success', items: [] }} unreadCount={0} />);
    expect(screen.getByText('No notifications')).toBeTruthy();

    rerender(
      <NotificationBell
        state={{ status: 'error', message: 'Service unavailable' }}
        unreadCount={0}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText('Could not load notifications')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
