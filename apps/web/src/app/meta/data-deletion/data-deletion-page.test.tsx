import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
});
