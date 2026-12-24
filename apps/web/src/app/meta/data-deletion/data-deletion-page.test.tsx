import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { DataDeletionPage } from './data-deletion-page';

const { mockGetStatus } = vi.hoisted(() => ({
  mockGetStatus: vi.fn(),
}));

vi.mock('@/lib/api/endpoints-connections', () => ({
  getMetaDataDeletionStatus: mockGetStatus,
}));

describe('DataDeletionPage', () => {
  it('shows an error when code is missing or malformed', () => {
    render(<DataDeletionPage code={undefined} />);
    expect(screen.getByRole('alert').textContent).toContain('valid confirmation code');
  });

  it('renders received, in_progress (without supportEmail), and completed states', async () => {
    mockGetStatus.mockResolvedValueOnce({
      status: 'in_progress',
      receivedAt: '2026-12-19T09:00:00Z',
      completedAt: null,
      supportEmail: null,
    });

    const { rerender } = render(<DataDeletionPage code="bbbbbbbbbbbbbbbbbbbbbb" />);
    await waitFor(() => {
      expect(screen.getByText(/Status: in progress/)).toBeDefined();
    });
    expect(screen.getByText('Questions? Contact us.')).toBeDefined();

    mockGetStatus.mockResolvedValueOnce({
      status: 'completed',
      receivedAt: '2026-12-01T09:00:00Z',
      completedAt: '2026-12-10T14:30:00Z',
      supportEmail: 'support@growspark.example',
    });

    rerender(<DataDeletionPage code="cccccccccccccccccccccc" />);
    await waitFor(() => {
      expect(screen.getByText(/Status: completed/)).toBeDefined();
    });
    expect(screen.getByText('Questions? Contact support@growspark.example.')).toBeDefined();
  });

  it('says when no request has this code, without Try again', async () => {
    mockGetStatus.mockRejectedValueOnce(
      new ApiRequestError({ status: 404, code: 'NOT_FOUND', message: 'x', requestId: 'r1' }),
    );
    render(<DataDeletionPage code="dddddddddddddddddddddd" />);
    expect((await screen.findByRole('alert')).textContent).toContain('No request was found');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('can be tried again after a network failure', async () => {
    const user = userEvent.setup();
    mockGetStatus.mockRejectedValueOnce(
      new ApiRequestError({ status: 0, code: 'NETWORK_ERROR', message: 'x', requestId: null }),
    );
    mockGetStatus.mockResolvedValueOnce({
      status: 'received',
      receivedAt: '2026-12-19T09:00:00Z',
      completedAt: null,
      supportEmail: null,
    });
    render(<DataDeletionPage code="eeeeeeeeeeeeeeeeeeeeee" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Cannot reach Marketing OS');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Status: received/)).toBeDefined();
  });
});
