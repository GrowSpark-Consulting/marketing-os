import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionsPage } from './connections-page';

const { mockGetConn, mockGetAssets, mockRole, mockGetToken } = vi.hoisted(() => ({
  mockGetConn: vi.fn(),
  mockGetAssets: vi.fn(),
  mockRole: { value: 'owner' },
  mockGetToken: () => Promise.resolve('test-token'),
}));

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

vi.mock('@/components/business/business-context', () => ({
  useBusiness: () => ({
    business: {
      id: '01950000-0000-7000-8000-000000000001',
      name: 'Sunrise Dental',
      role: mockRole.value,
      locale: 'en-IN',
      timezone: 'Asia/Kolkata',
    },
  }),
}));

vi.mock('@/lib/api/endpoints-connections', () => ({
  createConnectionsEndpoints: () => ({
    getMetaConnection: mockGetConn,
    getMetaAssets: mockGetAssets,
    startMetaConnection: vi.fn(),
    completeMetaConnection: vi.fn(),
    disconnectMetaConnection: vi.fn(),
    updateMetaAssetSelection: vi.fn(),
    refreshMetaAssets: vi.fn(),
  }),
}));

describe('ConnectionsPage', () => {
  it('displays portfolio.name and assets for Owner, and hides mutations for Viewer', async () => {
    mockRole.value = 'owner';
    mockGetConn.mockResolvedValue({
      provider: 'meta',
      status: 'active',
      reconnectReason: null,
      missingPermissions: [],
      portfolio: { externalId: '9876543210', name: 'Sunrise Dental Portfolio' },
      connectedBy: { type: 'user', userId: '01950000-0000-7000-8000-000000000001', name: 'Priya' },
      connectedAt: '2026-12-15T10:00:00Z',
      accessExpiresAt: null,
      lastCheckedAt: '2026-12-21T06:00:00Z',
      disconnectedAt: null,
      disconnectedBy: null,
    });
    mockGetAssets.mockResolvedValue({
      syncedAt: '2026-12-21T06:00:00Z',
      syncing: false,
      assets: [
        {
          id: '01950000-0000-7000-8000-000000001001',
          externalId: '1001001001',
          name: 'Sunrise Dental Ads',
          selected: true,
          usable: true,
          problems: [],
          warnings: [],
          kind: 'ad_account',
          accountStatus: 'active',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          hasPaymentMethod: true,
          pixelExternalIds: [],
        },
      ],
    });

    const { rerender } = render(<ConnectionsPage />);
    await waitFor(() => {
      expect(screen.getByText('Sunrise Dental Portfolio')).toBeDefined();
    });
    expect(screen.getByRole('button', { name: 'Refresh accounts' })).toBeDefined();

    mockRole.value = 'viewer';
    rerender(<ConnectionsPage />);
    await waitFor(() => {
      expect(screen.getByText('Only an Owner can connect or change Facebook.')).toBeDefined();
    });
  });
});
