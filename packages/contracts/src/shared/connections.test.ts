import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AD_ACCOUNT_CANNOT_RUN_REASONS,
  DEFAULTS_ISSUE_CODES,
  META_DISABLE_REASONS,
  META_PIXEL_QUIET_DAYS,
  metaDefaultsSchema,
  updateMetaDefaultsRequestSchema,
  completeMetaConnectionRequestSchema,
  connectedAssetsSchema,
  META_ASSET_SELECTION_LIMITS,
  META_CONNECT_INTRO,
  META_DATA_DELETION_TEXT,
  META_PERMISSIONS,
  SUPPORT_EMAIL_SETTING,
  metaConnectionSchema,
  metaDataDeletionStatusSchema,
  metaPermissionMissingDetailsSchema,
  startMetaConnectionRequestSchema,
  startMetaConnectionResponseSchema,
  updateAssetSelectionRequestSchema,
} from './connections.js';

const ID = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1a';
const ID2 = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1b';
const NOW = '2026-12-18T10:00:00.000Z';
const STATE = 'A'.repeat(42) + '_';

const notConnected = {
  provider: 'meta',
  status: 'not_connected',
  reconnectReason: null,
  missingPermissions: [],
  portfolio: null,
  connectedBy: null,
  connectedAt: null,
  accessExpiresAt: null,
  lastCheckedAt: null,
  disconnectedAt: null,
  disconnectedBy: null,
} as const;

describe('Meta connection (D23)', () => {
  it('parses not connected, and a connection that needs a reconnect for missing permissions', () => {
    expect(metaConnectionSchema.safeParse(notConnected).success).toBe(true);
    expect(
      metaConnectionSchema.safeParse({
        ...notConnected,
        status: 'needs_reconnect',
        reconnectReason: 'missing_permissions',
        missingPermissions: ['leads_retrieval', 'pages_manage_metadata'],
        portfolio: { externalId: '1234567890', name: 'GrowSpark' },
        connectedBy: { type: 'user', userId: ID, name: 'Nithisha' },
        connectedAt: NOW,
        lastCheckedAt: NOW,
      }).success,
    ).toBe(true);
  });

  it('never carries a token or Meta field names (strict)', () => {
    expect(metaConnectionSchema.safeParse({ ...notConnected, accessToken: 'EAAB' }).success).toBe(
      false,
    );
    expect(metaConnectionSchema.safeParse({ ...notConnected, scopes: 'ads_read' }).success).toBe(
      false,
    );
    expect(
      metaConnectionSchema.safeParse({ ...notConnected, missingPermissions: ['email'] }).success,
    ).toBe(false);
  });

  it('start takes an empty body and returns a facebook.com https address', () => {
    expect(startMetaConnectionRequestSchema.safeParse({}).success).toBe(true);
    expect(startMetaConnectionRequestSchema.safeParse({ redirect: 'x' }).success).toBe(false);
    const url = 'https://www.facebook.com/v27.0/dialog/oauth?client_id=1&state=x&config_id=2';
    expect(startMetaConnectionResponseSchema.safeParse({ url, expiresAt: NOW }).success).toBe(true);
    for (const bad of [
      'http://www.facebook.com/v27.0/dialog/oauth',
      'https://evil.example/facebook.com',
      'https://facebook.com.evil.example/',
    ]) {
      expect(
        startMetaConnectionResponseSchema.safeParse({ url: bad, expiresAt: NOW }).success,
      ).toBe(false);
    }
  });

  it('complete needs a code and a 43-character state', () => {
    expect(
      completeMetaConnectionRequestSchema.safeParse({ code: 'AQB-x_y', state: STATE }).success,
    ).toBe(true);
    expect(completeMetaConnectionRequestSchema.safeParse({ code: '', state: STATE }).success).toBe(
      false,
    );
    expect(
      completeMetaConnectionRequestSchema.safeParse({ code: 'a b', state: STATE }).success,
    ).toBe(false);
    expect(
      completeMetaConnectionRequestSchema.safeParse({ code: 'x', state: 'short' }).success,
    ).toBe(false);
    expect(
      completeMetaConnectionRequestSchema.safeParse({ code: 'x', state: STATE, businessId: ID })
        .success,
    ).toBe(false);
  });
});

describe('connected assets', () => {
  const base = {
    id: ID,
    externalId: '120000000000001',
    name: 'GrowSpark Ads',
    selected: true,
    usable: true,
    problems: [],
    warnings: [],
  };

  it('parses every kind', () => {
    const result = connectedAssetsSchema.safeParse({
      syncedAt: NOW,
      syncing: false,
      assets: [
        {
          ...base,
          kind: 'ad_account',
          accountStatus: 'active',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          hasPaymentMethod: null,
          pixelExternalIds: ['555'],
          warnings: ['payment_method_unknown'],
        },
        { ...base, id: ID2, kind: 'page', instagramAccountExternalId: null },
        { ...base, kind: 'instagram_account', username: 'growspark', pageExternalId: '9' },
        { ...base, kind: 'pixel', lastEventAt: null, adAccountExternalIds: [] },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('refuses a business portfolio as an asset, act_ prefixes and fields of another kind', () => {
    const parse = (asset: object) =>
      connectedAssetsSchema.safeParse({ syncedAt: null, syncing: false, assets: [asset] }).success;
    expect(parse({ ...base, kind: 'portfolio' })).toBe(false);
    expect(
      parse({ ...base, kind: 'page', externalId: 'act_1', instagramAccountExternalId: null }),
    ).toBe(false);
    expect(
      parse({ ...base, kind: 'page', instagramAccountExternalId: null, currency: 'INR' }),
    ).toBe(false);
  });

  it('selection takes unique asset IDs', () => {
    expect(updateAssetSelectionRequestSchema.safeParse({ assetIds: [] }).success).toBe(true);
    expect(updateAssetSelectionRequestSchema.safeParse({ assetIds: [ID, ID2] }).success).toBe(true);
    expect(updateAssetSelectionRequestSchema.safeParse({ assetIds: [ID, ID] }).success).toBe(false);
    expect(updateAssetSelectionRequestSchema.safeParse({ assetIds: ['120000'] }).success).toBe(
      false,
    );
    expect(META_ASSET_SELECTION_LIMITS.ad_account).toBe(1);
    expect(Object.isFrozen(META_ASSET_SELECTION_LIMITS)).toBe(true);
  });
});

describe('errors and the data-deletion page', () => {
  it('missing-permission details list at least one known permission', () => {
    expect(
      metaPermissionMissingDetailsSchema.safeParse({
        reason: 'meta_permission_missing',
        missingPermissions: ['ads_management'],
      }).success,
    ).toBe(true);
    expect(
      metaPermissionMissingDetailsSchema.safeParse({
        reason: 'meta_permission_missing',
        missingPermissions: [],
      }).success,
    ).toBe(false);
  });

  it('the status page shows a status and dates only', () => {
    expect(
      metaDataDeletionStatusSchema.safeParse({
        status: 'completed',
        receivedAt: NOW,
        completedAt: NOW,
      }).success,
    ).toBe(true);
    expect(
      metaDataDeletionStatusSchema.safeParse({
        status: 'completed',
        receivedAt: NOW,
        completedAt: NOW,
        businessId: ID,
      }).success,
    ).toBe(false);
  });

  it('every schema converts to JSON Schema (OpenAPI on day 13)', () => {
    for (const schema of [
      metaConnectionSchema,
      startMetaConnectionResponseSchema,
      completeMetaConnectionRequestSchema,
      connectedAssetsSchema,
      updateAssetSelectionRequestSchema,
      metaDataDeletionStatusSchema,
    ]) {
      expect(() => z.toJSONSchema(schema)).not.toThrow();
    }
  });
});

describe('approved wording and permissions (Raja, 19 Dec 2026)', () => {
  it('asks for instagram_basic (read-only), never Instagram insights or publishing', () => {
    expect(META_PERMISSIONS).toContain('instagram_basic');
    expect(META_PERMISSIONS).not.toContain('instagram_manage_insights');
    expect(META_PERMISSIONS).not.toContain('instagram_content_publish');
  });

  it('keeps the texts as data with placeholders, never a hard-coded support address', () => {
    expect(META_CONNECT_INTRO.canDo).toHaveLength(4);
    expect(META_DATA_DELETION_TEXT.statusLine).toContain('{code}');
    expect(META_DATA_DELETION_TEXT.contactLine).toContain('{supportEmail}');
    expect(JSON.stringify(META_DATA_DELETION_TEXT)).not.toMatch(/@/);
    expect(SUPPORT_EMAIL_SETTING).toBe('support.email');
  });

  it('the status page may carry the support address (optional while the route is built)', () => {
    const base = { status: 'received', receivedAt: NOW, completedAt: null } as const;
    expect(metaDataDeletionStatusSchema.safeParse(base).success).toBe(true);
    expect(
      metaDataDeletionStatusSchema.safeParse({ ...base, supportEmail: 'help@example.com' }).success,
    ).toBe(true);
    expect(metaDataDeletionStatusSchema.safeParse({ ...base, supportEmail: null }).success).toBe(
      true,
    );
    expect(
      metaDataDeletionStatusSchema.safeParse({ ...base, supportEmail: 'not-an-email' }).success,
    ).toBe(false);
  });
});

describe('ad account checks and defaults (day 13, for day 15)', () => {
  const adAccount = {
    id: ID,
    externalId: '120000000000001',
    name: 'GrowSpark Ads',
    selected: true,
    usable: true,
    problems: [],
    warnings: ['currency_mismatch', 'timezone_mismatch'],
    kind: 'ad_account',
    accountStatus: 'active',
    currency: 'USD',
    timezone: 'America/New_York',
    hasPaymentMethod: true,
    pixelExternalIds: [],
  } as const;
  const parse = (asset: object) =>
    connectedAssetsSchema.safeParse({ syncedAt: NOW, syncing: false, assets: [asset] });

  it('an ad account without the new fields still parses (additive, optional)', () => {
    expect(parse(adAccount).success).toBe(true);
  });

  it('carries spend cap, amount spent, linked Pages and the can-run summary', () => {
    const result = parse({
      ...adAccount,
      spendCap: { amountMinor: 500000, currency: 'USD' },
      amountSpent: { amountMinor: 500000, currency: 'USD' },
      linkedPageExternalIds: ['200000000000001'],
      canRunAds: false,
      cannotRunReason: 'spend_cap_reached',
      disableReason: null,
      metaReasonText: 'The account reached its spending limit.',
      nextStep: 'Raise or remove the spending limit in Meta Billing.',
      lastCheckedAt: NOW,
    });
    expect(result.success).toBe(true);
    expect(parse({ ...adAccount, spendCap: null, amountSpent: null }).success).toBe(true);
  });

  it('refuses money as a float, unknown reasons and an act_ linked Page', () => {
    expect(parse({ ...adAccount, spendCap: { amountMinor: 1.5, currency: 'USD' } }).success).toBe(
      false,
    );
    expect(parse({ ...adAccount, cannotRunReason: 'meta_said_so' }).success).toBe(false);
    expect(parse({ ...adAccount, disableReason: 'Some Meta text' }).success).toBe(false);
    expect(parse({ ...adAccount, linkedPageExternalIds: ['act_1'] }).success).toBe(false);
  });

  it('lists every cannot-run reason and Meta disable reason as our own codes', () => {
    expect(AD_ACCOUNT_CANNOT_RUN_REASONS).toEqual(
      expect.arrayContaining([
        'disabled',
        'unsettled_payment',
        'no_payment_method',
        'spend_cap_reached',
      ]),
    );
    expect(META_DISABLE_REASONS).toContain('other');
    expect(META_PIXEL_QUIET_DAYS).toBe(7);
  });

  it('defaults are two nullable asset IDs, both required', () => {
    expect(metaDefaultsSchema.safeParse({ adAccountId: ID, pageId: null }).success).toBe(true);
    expect(updateMetaDefaultsRequestSchema.safeParse({ adAccountId: null }).success).toBe(false);
    expect(
      updateMetaDefaultsRequestSchema.safeParse({ adAccountId: '1200', pageId: null }).success,
    ).toBe(false);
    expect(DEFAULTS_ISSUE_CODES).toEqual([
      'unknown_asset',
      'wrong_kind',
      'not_selected',
      'asset_not_usable',
    ]);
  });
});
