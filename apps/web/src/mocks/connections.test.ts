import {
  META_ASSET_SELECTION_LIMITS,
  connectedAssetsSchema,
  metaConnectionSchema,
  metaDataDeletionStatusSchema,
} from '@marketing-os/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createConnectionsEndpoints,
  getMetaDataDeletionStatus,
} from '@/lib/api/endpoints-connections';
import { ApiRequestError } from '@/lib/api/errors';
import { setupServer } from 'msw/node';
import { createEndpoints } from '@/lib/api/endpoints';
import { accountHandlers } from './accounts';
import { aiHandlers, MOCK_JOB_TIMING } from './ai';
import { connectionHandlers, resetMockConnections, setMockMetaConnection } from './connections';
import { getMockDb, resetMockDb } from './db';

const server = setupServer(...accountHandlers, ...aiHandlers, ...connectionHandlers);

beforeAll(() => {
  server.listen();
});
afterEach(() => {
  server.resetHandlers();
  resetMockDb();
  resetMockConnections();
});
afterAll(() => {
  server.close();
});

const api = createConnectionsEndpoints(() => Promise.resolve('mock-token'));

function sunriseId(): string {
  const biz = getMockDb().businesses[0];
  if (!biz) throw new Error('missing sunrise business');
  return biz.id;
}

function greenLeafId(): string {
  // Current user is Admin in Green Leaf Café (not Owner).
  const biz = getMockDb().businesses[1];
  if (!biz) throw new Error('missing green leaf business');
  return biz.id;
}

describe('mock Meta Connect API', () => {
  it('reads connection and assets validated against official schemas', async () => {
    const conn = await api.getMetaConnection(sunriseId());
    expect(metaConnectionSchema.parse(conn).portfolio?.name).toBe('Sunrise Dental Portfolio');

    const assets = await api.getMetaAssets(sunriseId());
    expect(connectedAssetsSchema.parse(assets).assets.length).toBeGreaterThan(0);
  });

  it('allows any member to read status, but restricts mutations to Owner', async () => {
    const adminBiz = greenLeafId();
    const conn = await api.getMetaConnection(adminBiz);
    expect(conn.status).toBe('active');

    await expect(api.startMetaConnection(adminBiz)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(api.disconnectMetaConnection(adminBiz)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(api.updateMetaAssetSelection(adminBiz, { assetIds: [] })).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
  });

  it('enforces META_ASSET_SELECTION_LIMITS and unusable asset checks', async () => {
    const biz = sunriseId();
    await expect(
      api.updateMetaAssetSelection(biz, {
        assetIds: ['01950000-0000-7000-8000-000000001002'],
      }),
    ).rejects.toThrow(ApiRequestError);

    expect(META_ASSET_SELECTION_LIMITS.ad_account).toBe(1);
    const updated = await api.updateMetaAssetSelection(biz, {
      assetIds: ['01950000-0000-7000-8000-000000001001'],
    });
    expect(updated.assets.find((a) => a.id.endsWith('1001'))?.selected).toBe(true);
    expect(updated.assets.find((a) => a.id.endsWith('2001'))?.selected).toBe(false);
  });

  it('supports start, complete, disconnect, and callback conflict errors', async () => {
    const biz = sunriseId();
    const start = await api.startMetaConnection(biz);
    expect(start.url).toContain('facebook.com');

    await expect(
      api.completeMetaConnection(biz, {
        code: 'ok_code',
        state: 'WrongStateTokenForMetaConnectFlow1234567890',
      }),
    ).rejects.toMatchObject({ status: 409 });

    const state = new URL(start.url).searchParams.get('state') ?? '';
    const completed = await api.completeMetaConnection(biz, { code: 'ok_code', state });
    expect(completed.status).toBe('active');

    const disconnected = await api.disconnectMetaConnection(biz);
    expect(disconnected.status).toBe('disconnected');
    expect((await api.getMetaAssets(biz)).assets).toEqual([]);
  });

  it('supports all five connection statuses', async () => {
    const biz = sunriseId();
    for (const status of [
      'not_connected',
      'active',
      'expiring',
      'needs_reconnect',
      'disconnected',
    ] as const) {
      setMockMetaConnection(biz, {
        provider: 'meta',
        status,
        reconnectReason: status === 'needs_reconnect' ? 'token_expired' : null,
        missingPermissions: [],
        portfolio:
          status === 'active' || status === 'expiring'
            ? { externalId: '9876543210', name: 'Sunrise Dental Portfolio' }
            : null,
        connectedBy: null,
        connectedAt: null,
        accessExpiresAt: null,
        lastCheckedAt: null,
        disconnectedAt: status === 'disconnected' ? '2026-12-20T00:00:00Z' : null,
        disconnectedBy: null,
      });
      const res = await api.getMetaConnection(biz);
      expect(res.status).toBe(status);
    }
  });

  it('returns public data-deletion statuses', async () => {
    const received = await getMetaDataDeletionStatus('aaaaaaaaaaaaaaaaaaaaaa');
    expect(metaDataDeletionStatusSchema.parse(received).status).toBe('received');

    const inProgress = await getMetaDataDeletionStatus('bbbbbbbbbbbbbbbbbbbbbb');
    expect(inProgress.status).toBe('in_progress');
    expect(inProgress.supportEmail).toBeNull();

    const completed = await getMetaDataDeletionStatus('cccccccccccccccccccccc');
    expect(completed.status).toBe('completed');
  });

  it('supports GET/PUT defaults with role and validation checks', async () => {
    const biz = sunriseId();
    const initial = await api.getMetaDefaults(biz);
    expect(initial).toEqual({ adAccountId: null, pageId: null });

    const saved = await api.updateMetaDefaults(biz, {
      adAccountId: '01950000-0000-7000-8000-000000001001',
      pageId: '01950000-0000-7000-8000-000000002001',
    });
    expect(saved.adAccountId).toBe('01950000-0000-7000-8000-000000001001');

    // Admin in Green Leaf Café can update defaults (no re-login needed).
    const adminSaved = await api.updateMetaDefaults(greenLeafId(), {
      adAccountId: '01950000-0000-7000-8000-000000001001',
      pageId: null,
    });
    expect(adminSaved.pageId).toBeNull();
  });

  it('refuses a default of the wrong kind or one that is not selected, with its reason', async () => {
    const biz = sunriseId();
    await expect(
      api.updateMetaDefaults(biz, {
        adAccountId: '01950000-0000-7000-8000-000000004001',
        pageId: null,
      }),
    ).rejects.toMatchObject({
      status: 400,
      details: { issues: [{ path: 'adAccountId', code: 'wrong_kind' }] },
    });
    await expect(
      api.updateMetaDefaults(biz, {
        adAccountId: '01950000-0000-7000-8000-000000001002',
        pageId: null,
      }),
    ).rejects.toMatchObject({ details: { issues: [{ code: 'not_selected' }] } });
  });

  it('clears a default when its account is deselected', async () => {
    const biz = sunriseId();
    await api.updateMetaDefaults(biz, {
      adAccountId: '01950000-0000-7000-8000-000000001001',
      pageId: '01950000-0000-7000-8000-000000002001',
    });
    await api.updateMetaAssetSelection(biz, {
      assetIds: ['01950000-0000-7000-8000-000000002001'],
    });
    expect(await api.getMetaDefaults(biz)).toEqual({
      adAccountId: null,
      pageId: '01950000-0000-7000-8000-000000002001',
    });
  });

  it('runs a refresh as a job, once at a time, and syncs until it is done', async () => {
    const biz = sunriseId();
    const jobs = createEndpoints(() => Promise.resolve('mock-token'));
    const timing = { ...MOCK_JOB_TIMING };
    const before = (await api.getMetaAssets(biz)).syncedAt;
    try {
      Object.assign(MOCK_JOB_TIMING, { queuedMs: 60_000, runningMs: 0 });
      const { jobId } = await api.refreshMetaAssets(biz);
      expect((await api.refreshMetaAssets(biz)).jobId).toBe(jobId);
      expect((await api.getMetaAssets(biz)).syncing).toBe(true);
      expect((await jobs.getJob(biz, jobId)).state).toBe('queued');

      Object.assign(MOCK_JOB_TIMING, { queuedMs: 0, runningMs: 0 });
      expect((await jobs.getJob(biz, jobId)).state).toBe('completed');
      const after = await api.getMetaAssets(biz);
      expect(after.syncing).toBe(false);
      expect(after.syncedAt).not.toBe(before);
    } finally {
      Object.assign(MOCK_JOB_TIMING, timing);
    }
  });
});
