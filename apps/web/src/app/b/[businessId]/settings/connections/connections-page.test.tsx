import type { ConnectedAsset, ConnectedAssets, JobStatus } from '@marketing-os/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { ConnectionsPage } from './connections-page';

const JOB_ID = '01950000-0000-7000-8000-000000009999';
const PAGE_ID = '01950000-0000-7000-8000-000000002001';

const { api, getJob, role, getToken } = vi.hoisted(() => ({
  api: {
    getMetaConnection: vi.fn(),
    getMetaAssets: vi.fn(),
    startMetaConnection: vi.fn(),
    completeMetaConnection: vi.fn(),
    disconnectMetaConnection: vi.fn(),
    updateMetaAssetSelection: vi.fn(),
    refreshMetaAssets: vi.fn(),
    getMetaDefaults: vi.fn(),
    updateMetaDefaults: vi.fn(),
  },
  getJob: vi.fn(),
  role: { value: 'owner' },
  getToken: () => Promise.resolve('test-token'),
}));

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

vi.mock('@/components/business/business-context', () => ({
  useBusiness: () => ({
    business: {
      id: '01950000-0000-7000-8000-000000000001',
      name: 'Sunrise Dental',
      role: role.value,
      locale: 'en-IN',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    },
  }),
}));

vi.mock('@/lib/api/endpoints-connections', () => ({ createConnectionsEndpoints: () => api }));
vi.mock('@/lib/api/endpoints', () => ({ createEndpoints: () => ({ getJob }) }));

const CONNECTION = {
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
};

const ACCOUNT: ConnectedAsset = {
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
};
const PAGE: ConnectedAsset = {
  id: PAGE_ID,
  externalId: '2001001001',
  name: 'Sunrise Dental Clinic',
  selected: true,
  usable: true,
  problems: [],
  warnings: [],
  kind: 'page',
  instagramAccountExternalId: null,
};
const ASSETS: ConnectedAssets = {
  syncedAt: '2026-12-21T06:00:00Z',
  syncing: false,
  assets: [ACCOUNT],
};

const job = (state: JobStatus['state']): JobStatus => ({
  id: JOB_ID,
  name: 'meta.assets_sync',
  state,
  attempts: 1,
  createdAt: '2026-12-22T09:00:00Z',
  finishedAt: null,
  failureCode: state === 'failed' ? 'SERVICE_UNAVAILABLE' : null,
  result: null,
});

const outage = () =>
  new ApiRequestError({ status: 503, code: 'SERVICE_UNAVAILABLE', message: 'x', requestId: 'r' });

beforeEach(() => {
  vi.resetAllMocks();
  role.value = 'owner';
  api.getMetaConnection.mockResolvedValue(CONNECTION);
  api.getMetaAssets.mockResolvedValue(ASSETS);
  api.getMetaDefaults.mockResolvedValue({ adAccountId: null, pageId: null });
  api.refreshMetaAssets.mockResolvedValue({ jobId: JOB_ID });
});

describe('ConnectionsPage', () => {
  it('displays portfolio.name and assets for Owner, and hides mutations for Viewer', async () => {
    const { rerender } = render(<ConnectionsPage />);
    expect(await screen.findByText('Sunrise Dental Portfolio')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Refresh accounts' })).toBeDefined();
    // Day 15: the chosen ad account's checks. No Page is chosen in this data, so ads cannot run.
    expect(screen.getByText('Ads cannot run')).toBeDefined();
    expect(screen.getByRole('listitem', { name: 'Facebook Page' }).textContent).toContain(
      'Choose a Facebook Page',
    );

    role.value = 'viewer';
    rerender(<ConnectionsPage />);
    expect(await screen.findByText('Only an Owner can connect or change Facebook.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Refresh accounts' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();
  });

  it('never shows failed defaults as "no defaults", which a save would then write', async () => {
    const user = userEvent.setup();
    api.getMetaDefaults.mockRejectedValueOnce(outage());
    render(<ConnectionsPage />);
    expect(await screen.findByText(/default accounts could not be loaded/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Save defaults' })).toBeDefined();
  });

  it('lets an Admin save the defaults', async () => {
    const user = userEvent.setup();
    role.value = 'admin';
    api.getMetaAssets.mockResolvedValue({ ...ASSETS, assets: [ACCOUNT, PAGE] });
    api.updateMetaDefaults.mockResolvedValue({ adAccountId: null, pageId: PAGE_ID });
    render(<ConnectionsPage />);
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Default Facebook Page' }),
      PAGE_ID,
    );
    await user.click(screen.getByRole('button', { name: 'Save defaults' }));
    expect(await screen.findByText('Defaults saved.')).toBeDefined();
    expect(api.updateMetaDefaults).toHaveBeenCalledWith(expect.any(String), {
      adAccountId: null,
      pageId: PAGE_ID,
    });
  });
});

describe('ConnectionsPage: refresh', () => {
  it('follows the job, then reads the connection, accounts and defaults again', async () => {
    const user = userEvent.setup();
    getJob.mockResolvedValueOnce(job('running')).mockResolvedValue(job('completed'));
    render(<ConnectionsPage />);
    await user.click(await screen.findByRole('button', { name: 'Refresh accounts' }));
    expect(screen.getByRole('button', { name: 'Refreshing…' })).toBeDefined();
    expect(
      await screen.findByRole('button', { name: 'Refresh accounts' }, { timeout: 5_000 }),
    ).toBeDefined();
    expect(getJob).toHaveBeenCalledTimes(2);
    expect(getJob.mock.calls[0]?.[1]).toBe(JOB_ID);
    expect(api.getMetaConnection).toHaveBeenCalledTimes(2);
    expect(api.getMetaAssets).toHaveBeenCalledTimes(2);
    expect(api.getMetaDefaults).toHaveBeenCalledTimes(2);
  });

  it('says so when the job failed', async () => {
    const user = userEvent.setup();
    getJob.mockResolvedValue(job('failed'));
    render(<ConnectionsPage />);
    await user.click(await screen.findByRole('button', { name: 'Refresh accounts' }));
    expect((await screen.findByText(/last refresh did not finish/)).getAttribute('role')).toBe(
      'alert',
    );
    expect(screen.getByRole('button', { name: 'Refresh accounts' })).toBeDefined();
  });

  it('shows a connection that stopped working during the refresh', async () => {
    const user = userEvent.setup();
    getJob.mockResolvedValue(job('failed'));
    render(<ConnectionsPage />);
    const refresh = await screen.findByRole('button', { name: 'Refresh accounts' });
    api.getMetaConnection.mockResolvedValue({
      ...CONNECTION,
      status: 'needs_reconnect',
      reconnectReason: 'token_invalid',
    });
    await user.click(refresh);
    expect(await screen.findByText(/no longer accepts this connection/)).toBeDefined();
    // The API refuses a refresh now (409 connection_not_active).
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Refresh/ })).toBeNull();
    });
  });

  it('follows a sync it did not start until it ends', async () => {
    api.getMetaAssets
      .mockResolvedValueOnce({ ...ASSETS, syncedAt: null, syncing: true })
      .mockResolvedValue({ ...ASSETS, syncedAt: '2026-12-22T09:00:00Z' });
    render(<ConnectionsPage />);
    expect(await screen.findByRole('button', { name: 'Refreshing…' })).toBeDefined();
    expect(
      await screen.findByRole('button', { name: 'Refresh accounts' }, { timeout: 5_000 }),
    ).toBeDefined();
    expect(api.refreshMetaAssets).not.toHaveBeenCalled();
    expect(screen.queryByText(/did not finish/)).toBeNull();
  });
});
