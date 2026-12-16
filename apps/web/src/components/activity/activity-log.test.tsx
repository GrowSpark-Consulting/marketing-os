import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { formatDate } from '@/lib/format';
import { ActivityLog, type ActivityItem } from './activity-log';

const entries: readonly ActivityItem[] = [
  {
    id: 'act-1',
    actorLabel: 'Priya',
    action: 'updated business settings',
    targetLabel: 'Sunrise Dental',
    detail: 'Timezone set to Asia/Kolkata.',
    createdAt: '2026-12-12T18:45:00.000Z',
  },
];

describe('ActivityLog', () => {
  it('renders actor, action, target, and timestamp in the supplied business timezone', () => {
    const business = { locale: 'en-IN', timezone: 'Asia/Kolkata' };
    render(<ActivityLog state={{ status: 'success', items: entries }} business={business} />);

    expect(screen.getByText('Priya')).toBeTruthy();
    expect(screen.getByText('updated business settings')).toBeTruthy();
    expect(screen.getByText(/Sunrise Dental/)).toBeTruthy();
    expect(screen.getByText(formatDate('2026-12-12T18:45:00.000Z', business))).toBeTruthy();
  });

  it('shows Timezone unavailable instead of assuming browser timezone when business is omitted', () => {
    render(<ActivityLog state={{ status: 'success', items: entries }} />);
    expect(screen.getByText('Timezone unavailable')).toBeTruthy();
  });

  it('renders loading, empty, error, and unavailable states', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<ActivityLog state={{ status: 'loading' }} />);
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');

    rerender(<ActivityLog state={{ status: 'success', items: [] }} />);
    expect(screen.getByText('No activity yet')).toBeTruthy();

    rerender(
      <ActivityLog state={{ status: 'error', message: 'Failed to load' }} onRetry={onRetry} />,
    );
    expect(screen.getByText('Activity log could not be loaded')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<ActivityLog state={{ status: 'unavailable' }} />);
    expect(screen.getByText('Activity log is unavailable')).toBeTruthy();
  });

  it('supports optional filter and load-more callbacks only when provided', async () => {
    const user = userEvent.setup();
    const onFilterChange = vi.fn();
    const onLoadMore = vi.fn();
    render(
      <ActivityLog
        state={{ status: 'success', items: entries }}
        business={{ locale: 'en-IN', timezone: 'Asia/Kolkata' }}
        filters={[
          { value: '', label: 'All activity' },
          { value: 'ai', label: 'AI actions' },
        ]}
        selectedFilter=""
        onFilterChange={onFilterChange}
        hasMore
        onLoadMore={onLoadMore}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Filter activity'), 'ai');
    expect(onFilterChange).toHaveBeenCalledExactlyOnceWith('ai');

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});
