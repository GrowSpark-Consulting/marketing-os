import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalsInbox, type ApprovalItem } from './approvals-inbox';

const sampleItems: readonly ApprovalItem[] = [
  {
    id: 'apr-decided',
    title: 'Publish blog post',
    summary: '5 tips for dental hygiene',
    isPending: false,
    statusLabel: 'Approved',
    statusTone: 'success',
    requestedBy: 'AI Assistant',
    createdAt: '2026-12-10T09:00:00.000Z',
  },
  {
    id: 'apr-pending-1',
    title: 'Publish website update',
    summary: 'Home page hero and services update',
    isPending: true,
    statusLabel: 'Pending',
    statusTone: 'warning',
    details: 'Updates headline and clinic hours.',
    requestedBy: 'Priya',
    createdAt: '2026-12-12T10:00:00.000Z',
  },
];

describe('ApprovalsInbox', () => {
  it('renders pending approvals before decided approvals', () => {
    render(
      <ApprovalsInbox
        state={{ status: 'success', items: sampleItems }}
        business={{ locale: 'en-IN', timezone: 'Asia/Kolkata' }}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('Publish website update');
    expect(items[1]?.textContent).toContain('Publish blog post');
  });

  it('renders loading, empty, error, and unavailable states', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<ApprovalsInbox state={{ status: 'loading' }} />);
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');

    rerender(<ApprovalsInbox state={{ status: 'success', items: [] }} />);
    expect(screen.getByText('No approvals yet')).toBeTruthy();

    rerender(
      <ApprovalsInbox state={{ status: 'error', message: 'Network error' }} onRetry={onRetry} />,
    );
    expect(screen.getByText('Approvals could not be loaded')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<ApprovalsInbox state={{ status: 'unavailable' }} />);
    expect(screen.getByText('Approvals are unavailable')).toBeTruthy();
  });

  it('calls onApprove and prevents premature removal until parent updates state', async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    render(
      <ApprovalsInbox
        state={{ status: 'success', items: [sampleItems[1] as ApprovalItem] }}
        onApprove={onApprove}
        onReject={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onApprove).toHaveBeenCalledExactlyOnceWith('apr-pending-1');
    // Item remains in list until parent updates state.
    expect(screen.getByText('Publish website update')).toBeTruthy();
  });

  it('disables actions and blocks duplicate clicks while submittingId matches', async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    render(
      <ApprovalsInbox
        state={{ status: 'success', items: [sampleItems[1] as ApprovalItem] }}
        submittingId="apr-pending-1"
        onApprove={onApprove}
        onReject={vi.fn()}
      />,
    );

    const submittingButton = screen.getByRole('button', { name: 'Submitting…' });
    expect(submittingButton).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', true);
    await user.click(submittingButton);
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('handles reject with required note validation and callback', async () => {
    const user = userEvent.setup();
    const onReject = vi.fn();
    render(
      <ApprovalsInbox
        state={{ status: 'success', items: [sampleItems[1] as ApprovalItem] }}
        requireRejectNote
        onApprove={vi.fn()}
        onReject={onReject}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.click(screen.getByRole('button', { name: 'Confirm reject' }));
    expect(screen.getByText('Please enter a reason for rejecting.')).toBeTruthy();
    expect(onReject).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Rejection note/), '  Needs pricing update  ');
    await user.click(screen.getByRole('button', { name: 'Confirm reject' }));
    expect(onReject).toHaveBeenCalledExactlyOnceWith('apr-pending-1', 'Needs pricing update');
  });

  it('expands approval details when View details is clicked', async () => {
    const user = userEvent.setup();
    render(
      <ApprovalsInbox state={{ status: 'success', items: [sampleItems[1] as ApprovalItem] }} />,
    );
    const item = screen.getByRole('listitem');
    await user.click(within(item).getByRole('button', { name: 'View details' }));
    expect(within(item).getByText('Updates headline and clinic hours.')).toBeTruthy();
  });
});
