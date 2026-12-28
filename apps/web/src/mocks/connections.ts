/**
 * MSW handlers for Meta Connect routes (contracts shared/connections.ts; D23).
 * Every fixture and response is validated against the real Zod schemas.
 */
import {
  META_ASSET_SELECTION_LIMITS,
  completeMetaConnectionRequestSchema,
  connectedAssetsSchema,
  metaConnectionSchema,
  metaDataDeletionStatusSchema,
  metaDefaultsSchema,
  refreshConnectedAssetsResponseSchema,
  startMetaConnectionResponseSchema,
  updateAssetSelectionRequestSchema,
  updateMetaDefaultsRequestSchema,
  type ConnectedAsset,
  type ConnectedAssets,
  type MetaConnection,
  type MetaDataDeletionStatus,
  type MetaDefaults,
} from '@marketing-os/contracts';
import { http, HttpResponse } from 'msw';
import { addMockAiJob, isMockJobDone, type MockAiJob } from './ai';
import { getMockDb, saveMockDb } from './db';

const BASE = '*/api/v1/businesses/:businessId/connections/meta';
const PUBLIC_DELETION = '*/api/v1/connections/meta/data-deletion/:confirmationCode';

const INITIAL_CONNECTION: MetaConnection = metaConnectionSchema.parse({
  provider: 'meta',
  status: 'active',
  reconnectReason: null,
  missingPermissions: [],
  portfolio: { externalId: '9876543210', name: 'Sunrise Dental Portfolio' },
  connectedBy: {
    type: 'user',
    userId: '01950000-0000-7000-8000-000000000001',
    name: 'Priya Raman',
  },
  connectedAt: '2026-12-15T10:00:00Z',
  accessExpiresAt: null,
  lastCheckedAt: '2026-12-21T06:00:00Z',
  disconnectedAt: null,
  disconnectedBy: null,
});

const INITIAL_ASSETS: ConnectedAssets = connectedAssetsSchema.parse({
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
      pixelExternalIds: ['4001001001'],
      spendCap: { amountMinor: 5000000, currency: 'INR' },
      amountSpent: { amountMinor: 1250000, currency: 'INR' },
      linkedPageExternalIds: ['2001001001'],
      canRunAds: true,
      cannotRunReason: null,
      disableReason: null,
      metaReasonText: null,
      nextStep: null,
      lastCheckedAt: '2026-12-21T06:00:00Z',
    },
    {
      id: '01950000-0000-7000-8000-000000001002',
      externalId: '1001001002',
      name: 'Sunrise Old Account',
      selected: false,
      usable: false,
      problems: ['account_disabled'],
      warnings: [],
      kind: 'ad_account',
      accountStatus: 'disabled',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      hasPaymentMethod: false,
      pixelExternalIds: [],
      spendCap: null,
      amountSpent: { amountMinor: 320000, currency: 'INR' },
      linkedPageExternalIds: [],
      canRunAds: false,
      cannotRunReason: 'disabled',
      disableReason: 'unused_account',
      metaReasonText: 'Facebook closed it because it was not used.',
      nextStep:
        'Open Account Quality in Meta Business Suite to see the details and request a review, or choose another ad account.',
      lastCheckedAt: '2026-12-21T06:00:00Z',
    },
    {
      id: '01950000-0000-7000-8000-000000002001',
      externalId: '2001001001',
      name: 'Sunrise Dental Clinic',
      selected: true,
      usable: true,
      problems: [],
      warnings: [],
      kind: 'page',
      instagramAccountExternalId: '3001001001',
    },
    {
      id: '01950000-0000-7000-8000-000000003001',
      externalId: '3001001001',
      name: 'Sunrise Dental IG',
      selected: true,
      usable: true,
      problems: [],
      warnings: [],
      kind: 'instagram_account',
      username: 'sunrisedental.in',
      pageExternalId: '2001001001',
    },
    {
      id: '01950000-0000-7000-8000-000000004001',
      externalId: '4001001001',
      name: 'Sunrise Clinic Pixel',
      selected: true,
      usable: true,
      problems: [],
      warnings: [],
      kind: 'pixel',
      lastEventAt: '2026-12-21T05:30:00Z',
      adAccountExternalIds: ['1001001001'],
    },
  ],
});

const DELETION_RECORDS: Record<string, MetaDataDeletionStatus> = {
  aaaaaaaaaaaaaaaaaaaaaa: metaDataDeletionStatusSchema.parse({
    status: 'received',
    receivedAt: '2026-12-20T09:00:00Z',
    completedAt: null,
    supportEmail: 'support@growspark.example',
  }),
  bbbbbbbbbbbbbbbbbbbbbb: metaDataDeletionStatusSchema.parse({
    status: 'in_progress',
    receivedAt: '2026-12-19T09:00:00Z',
    completedAt: null,
    supportEmail: null,
  }),
  cccccccccccccccccccccc: metaDataDeletionStatusSchema.parse({
    status: 'completed',
    receivedAt: '2026-12-01T09:00:00Z',
    completedAt: '2026-12-10T14:30:00Z',
    supportEmail: 'support@growspark.example',
  }),
};

const connectionsByBusiness = new Map<string, MetaConnection>();
const assetsByBusiness = new Map<string, ConnectedAssets>();
const defaultsByBusiness = new Map<string, MetaDefaults>();
const pendingStates = new Map<string, string>();
const syncJobs = new Map<string, MockAiJob>();

/** The default Page and ad account of a business. */
export function getMockMetaDefaults(businessId: string): MetaDefaults {
  return defaultsByBusiness.get(businessId) ?? { adAccountId: null, pageId: null };
}

export function resetMockConnections() {
  connectionsByBusiness.clear();
  assetsByBusiness.clear();
  defaultsByBusiness.clear();
  pendingStates.clear();
  syncJobs.clear();
}

export function setMockMetaConnection(businessId: string, connection: MetaConnection) {
  connectionsByBusiness.set(businessId, metaConnectionSchema.parse(connection));
}

export function setMockMetaAssets(businessId: string, assets: ConnectedAssets) {
  assetsByBusiness.set(businessId, connectedAssetsSchema.parse(assets));
}

export function getMockMetaConnection(businessId: string): MetaConnection {
  return connectionsByBusiness.get(businessId) ?? INITIAL_CONNECTION;
}

/** Our copy of the assets; `syncing` until the refresh job is done, then a new sync time. */
export function getMockMetaAssets(businessId: string): ConnectedAssets {
  const assets = assetsByBusiness.get(businessId) ?? INITIAL_ASSETS;
  const job = syncJobs.get(businessId);
  if (job === undefined) return assets;
  if (!isMockJobDone(job)) return { ...assets, syncing: true };
  syncJobs.delete(businessId);
  const synced = { ...assets, syncing: false, syncedAt: new Date().toISOString() };
  assetsByBusiness.set(businessId, synced);
  return synced;
}

function memberRole(businessId: string) {
  const db = getMockDb();
  const business = db.businesses.find((b) => b.id === businessId);
  if (!business) return null;
  const membership = db.memberships.find(
    (m) => m.businessId === businessId && m.userId === db.currentUserId && m.status === 'active',
  );
  return membership?.role ?? null;
}

function err(status: number, code: string, message: string, details?: unknown) {
  return HttpResponse.json(
    {
      error: {
        code,
        message,
        ...(details === undefined ? {} : { details }),
        requestId: 'req-mock-meta',
      },
    },
    { status },
  );
}

export const connectionHandlers = [
  http.get(BASE, ({ params }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    return HttpResponse.json(metaConnectionSchema.parse(getMockMetaConnection(businessId)));
  }),

  http.post(`${BASE}/start`, ({ params }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    if (role !== 'owner') {
      return err(403, 'FORBIDDEN', 'Only an Owner can connect Facebook.', {
        reason: 'role_not_allowed',
      });
    }
    const state = 'MockStateTokenForMetaConnectFlow12345678901';
    pendingStates.set(businessId, state);
    return HttpResponse.json(
      startMetaConnectionResponseSchema.parse({
        url: `https://www.facebook.com/v27.0/dialog/oauth?state=${state}`,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      }),
    );
  }),

  http.post(`${BASE}/complete`, async ({ params, request }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    if (role !== 'owner') {
      return err(403, 'FORBIDDEN', 'Only an Owner can connect Facebook.', {
        reason: 'role_not_allowed',
      });
    }
    const parsed = completeMetaConnectionRequestSchema.safeParse(await request.json());
    if (!parsed.success) {
      return err(409, 'CONFLICT', 'The connection was not saved, start again.', {
        reason: 'connect_state_invalid',
      });
    }
    if (parsed.data.code === 'rejected_code') {
      return err(409, 'CONFLICT', 'The connection was not saved, start again.', {
        reason: 'meta_code_rejected',
      });
    }
    const expectedState = pendingStates.get(businessId);
    if (expectedState !== undefined && parsed.data.state !== expectedState) {
      return err(409, 'CONFLICT', 'The connection was not saved, start again.', {
        reason: 'connect_state_invalid',
      });
    }
    pendingStates.delete(businessId);
    const now = new Date().toISOString();
    const next = metaConnectionSchema.parse({
      ...INITIAL_CONNECTION,
      status: 'active',
      connectedAt: now,
      lastCheckedAt: now,
    });
    connectionsByBusiness.set(businessId, next);
    return HttpResponse.json(next);
  }),

  http.delete(BASE, ({ params }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    if (role !== 'owner') {
      return err(403, 'FORBIDDEN', 'Only an Owner can disconnect Facebook.', {
        reason: 'role_not_allowed',
      });
    }
    const now = new Date().toISOString();
    const next = metaConnectionSchema.parse({
      provider: 'meta',
      status: 'disconnected',
      reconnectReason: null,
      missingPermissions: [],
      portfolio: null,
      connectedBy: null,
      connectedAt: null,
      accessExpiresAt: null,
      lastCheckedAt: null,
      disconnectedAt: now,
      disconnectedBy: {
        type: 'user',
        userId: '01950000-0000-7000-8000-000000000001',
        name: 'Priya Raman',
      },
    });
    connectionsByBusiness.set(businessId, next);
    assetsByBusiness.set(
      businessId,
      connectedAssetsSchema.parse({ syncedAt: null, syncing: false, assets: [] }),
    );
    defaultsByBusiness.set(businessId, { adAccountId: null, pageId: null });
    return HttpResponse.json(next);
  }),

  http.get(`${BASE}/assets`, ({ params }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    const conn = getMockMetaConnection(businessId);
    if (conn.status === 'not_connected' || conn.status === 'disconnected') {
      return HttpResponse.json(
        connectedAssetsSchema.parse({ syncedAt: null, syncing: false, assets: [] }),
      );
    }
    return HttpResponse.json(connectedAssetsSchema.parse(getMockMetaAssets(businessId)));
  }),

  http.put(`${BASE}/assets/selection`, async ({ params, request }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    if (role !== 'owner') {
      return err(403, 'FORBIDDEN', 'Only an Owner can change connected accounts.', {
        reason: 'role_not_allowed',
      });
    }
    const conn = getMockMetaConnection(businessId);
    if (conn.status !== 'active' && conn.status !== 'expiring') {
      return err(409, 'CONFLICT', 'Connect Facebook before choosing accounts.', {
        reason: 'connection_not_active',
      });
    }
    const parsed = updateAssetSelectionRequestSchema.safeParse(await request.json());
    if (!parsed.success) {
      return err(400, 'VALIDATION_ERROR', 'Invalid asset selection.');
    }

    const current = getMockMetaAssets(businessId);
    const byId = new Map(current.assets.map((a) => [a.id, a]));
    const counts: Record<ConnectedAsset['kind'], number> = {
      ad_account: 0,
      page: 0,
      instagram_account: 0,
      pixel: 0,
    };

    for (let i = 0; i < parsed.data.assetIds.length; i += 1) {
      const id = parsed.data.assetIds[i];
      if (id === undefined) continue;
      const asset = byId.get(id);
      if (!asset) {
        return err(400, 'VALIDATION_ERROR', 'Unknown asset.', {
          issues: [{ path: `assetIds.${i}`, code: 'unknown_asset', message: 'Unknown asset' }],
        });
      }
      if (!asset.usable) {
        return err(400, 'VALIDATION_ERROR', 'Asset cannot be selected.', {
          issues: [
            { path: `assetIds.${i}`, code: 'asset_not_usable', message: 'Asset is not usable' },
          ],
        });
      }
      counts[asset.kind] += 1;
      if (counts[asset.kind] > META_ASSET_SELECTION_LIMITS[asset.kind]) {
        return err(400, 'VALIDATION_ERROR', 'Too many assets selected.', {
          issues: [
            {
              path: 'assetIds',
              code: 'too_many_selected',
              message: `Too many ${asset.kind} assets selected`,
            },
          ],
        });
      }
    }

    const selectedSet = new Set(parsed.data.assetIds);
    const updated = connectedAssetsSchema.parse({
      ...current,
      assets: current.assets.map((a) => ({ ...a, selected: selectedSet.has(a.id) })),
    });
    assetsByBusiness.set(businessId, updated);
    // Deselecting an account clears it as a default (contract: metaDefaultsSchema).
    const defaults = defaultsByBusiness.get(businessId);
    if (defaults !== undefined) {
      const keep = (id: string | null) => (id !== null && selectedSet.has(id) ? id : null);
      defaultsByBusiness.set(businessId, {
        adAccountId: keep(defaults.adAccountId),
        pageId: keep(defaults.pageId),
      });
    }
    return HttpResponse.json(updated);
  }),

  http.post(`${BASE}/assets/refresh`, ({ params }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    if (role !== 'owner' && role !== 'admin') {
      return err(403, 'FORBIDDEN', 'Only an Owner or Admin can refresh assets.', {
        reason: 'role_not_allowed',
      });
    }
    const conn = getMockMetaConnection(businessId);
    if (conn.status !== 'active' && conn.status !== 'expiring') {
      return err(409, 'CONFLICT', 'Connect Facebook first.', { reason: 'connection_not_active' });
    }
    // A refresh already running returns its job.
    let job = getMockMetaAssets(businessId).syncing ? syncJobs.get(businessId) : undefined;
    if (job === undefined) {
      const db = getMockDb();
      job = addMockAiJob(db, {
        businessId,
        userId: db.currentUserId,
        name: 'meta.assets_sync',
      });
      // Not an AI task: it uses no credits.
      job.charged = true;
      saveMockDb();
      syncJobs.set(businessId, job);
    }
    return HttpResponse.json(refreshConnectedAssetsResponseSchema.parse({ jobId: job.id }), {
      status: 202,
    });
  }),

  http.get(`${BASE}/defaults`, ({ params }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    const saved = defaultsByBusiness.get(businessId) ?? { adAccountId: null, pageId: null };
    return HttpResponse.json(metaDefaultsSchema.parse(saved));
  }),

  http.put(`${BASE}/defaults`, async ({ params, request }) => {
    const businessId = String(params.businessId);
    const role = memberRole(businessId);
    if (role === null) return err(404, 'NOT_FOUND', 'Business not found');
    if (role !== 'owner' && role !== 'admin') {
      return err(403, 'FORBIDDEN', 'Only an Owner or Admin can change defaults.', {
        reason: 'role_not_allowed',
      });
    }
    const conn = getMockMetaConnection(businessId);
    if (conn.status !== 'active' && conn.status !== 'expiring') {
      return err(409, 'CONFLICT', 'Connect Facebook before choosing defaults.', {
        reason: 'connection_not_active',
      });
    }
    const parsed = updateMetaDefaultsRequestSchema.safeParse(await request.json());
    if (!parsed.success) {
      return err(400, 'VALIDATION_ERROR', 'Invalid defaults.');
    }
    const current = getMockMetaAssets(businessId);
    const byId = new Map(current.assets.map((a) => [a.id, a]));
    const checks: {
      path: 'adAccountId' | 'pageId';
      id: string | null;
      kind: 'ad_account' | 'page';
    }[] = [
      { path: 'adAccountId', id: parsed.data.adAccountId, kind: 'ad_account' },
      { path: 'pageId', id: parsed.data.pageId, kind: 'page' },
    ];
    for (const item of checks) {
      if (item.id === null) continue;
      const asset = byId.get(item.id);
      if (!asset) {
        return err(400, 'VALIDATION_ERROR', 'Unknown asset.', {
          issues: [{ path: item.path, code: 'unknown_asset', message: 'Unknown asset' }],
        });
      }
      if (asset.kind !== item.kind) {
        return err(400, 'VALIDATION_ERROR', 'Wrong asset kind.', {
          issues: [{ path: item.path, code: 'wrong_kind', message: 'Wrong asset kind' }],
        });
      }
      if (!asset.selected) {
        return err(400, 'VALIDATION_ERROR', 'Select this asset first.', {
          issues: [{ path: item.path, code: 'not_selected', message: 'Asset is not selected' }],
        });
      }
      if (!asset.usable) {
        return err(400, 'VALIDATION_ERROR', 'Asset is not usable.', {
          issues: [{ path: item.path, code: 'asset_not_usable', message: 'Asset is not usable' }],
        });
      }
    }
    const next = metaDefaultsSchema.parse(parsed.data);
    defaultsByBusiness.set(businessId, next);
    return HttpResponse.json(next);
  }),

  http.get(PUBLIC_DELETION, ({ params }) => {
    const code = String(params.confirmationCode);
    const record = DELETION_RECORDS[code];
    if (!record) return err(404, 'NOT_FOUND', 'Deletion request not found');
    return HttpResponse.json(metaDataDeletionStatusSchema.parse(record));
  }),
];
