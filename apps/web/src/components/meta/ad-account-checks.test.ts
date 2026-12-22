import type { ConnectedAsset, ConnectedAssets } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { adAccountHealth, type AdAccountHealth } from './ad-account-checks';

const NOW = Date.parse('2026-12-22T09:00:00Z');
const BUSINESS = { currency: 'INR', timezone: 'Asia/Kolkata' };

const ACCOUNT: Extract<ConnectedAsset, { kind: 'ad_account' }> = {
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
};

const PAGE: Extract<ConnectedAsset, { kind: 'page' }> = {
  id: '01950000-0000-7000-8000-000000002001',
  externalId: '2001001001',
  name: 'Sunrise Dental Clinic',
  selected: true,
  usable: true,
  problems: [],
  warnings: [],
  kind: 'page',
  instagramAccountExternalId: null,
};

const PIXEL: Extract<ConnectedAsset, { kind: 'pixel' }> = {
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
};

function assets(...list: ConnectedAsset[]): ConnectedAssets {
  return { syncedAt: '2026-12-22T08:00:00Z', syncing: false, assets: list };
}

function checked(health: AdAccountHealth) {
  if (health.status !== 'checked') throw new Error('expected checks');
  return health;
}

function tone(health: AdAccountHealth, id: string) {
  return checked(health).checks.find((check) => check.id === id)?.tone;
}

describe('adAccountHealth', () => {
  it('has nothing to check without a chosen ad account', () => {
    expect(adAccountHealth(assets({ ...ACCOUNT, selected: false }), BUSINESS, NOW)).toEqual({
      status: 'no_account',
    });
  });

  it('passes every check for a healthy account with a Page and a live Pixel', () => {
    const health = checked(adAccountHealth(assets(ACCOUNT, PAGE, PIXEL), BUSINESS, NOW));
    expect(health.canRunAds).toBe(true);
    expect(health.reasons).toEqual([]);
    expect(health.checks.map((check) => [check.id, check.tone])).toEqual([
      ['status', 'pass'],
      ['currency', 'pass'],
      ['timezone', 'pass'],
      ['payment', 'pass'],
      ['pixel', 'pass'],
      ['page', 'pass'],
    ]);
  });

  it('blocks ads without a payment method or a Page, and lists both reasons', () => {
    const health = checked(
      adAccountHealth(assets({ ...ACCOUNT, hasPaymentMethod: false }, PIXEL), BUSINESS, NOW),
    );
    expect(health.canRunAds).toBe(false);
    expect(health.reasons).toHaveLength(2);
    expect(health.reasons[0]).toMatch(/No payment method/);
    expect(health.reasons[1]).toMatch(/Choose a Facebook Page/);
  });

  it('blocks a disabled or unpaid account with Facebook’s reason', () => {
    const disabled = adAccountHealth(
      assets(
        { ...ACCOUNT, accountStatus: 'disabled', usable: false, problems: ['account_disabled'] },
        PAGE,
      ),
      BUSINESS,
      NOW,
    );
    expect(tone(disabled, 'status')).toBe('fail');
    const unpaid = checked(
      adAccountHealth(assets({ ...ACCOUNT, accountStatus: 'payment_issue' }, PAGE), BUSINESS, NOW),
    );
    expect(unpaid.reasons[0]).toMatch(/unpaid balance/);
  });

  it('blocks an active account Marketing OS lacks access to', () => {
    const health = checked(
      adAccountHealth(
        assets({ ...ACCOUNT, usable: false, problems: ['insufficient_access'] }, PAGE),
        BUSINESS,
        NOW,
      ),
    );
    expect(health.canRunAds).toBe(false);
    expect(health.reasons[0]).toMatch(/full control/);
  });

  it('warns, without blocking, on another currency or time zone', () => {
    const health = checked(
      adAccountHealth(
        assets({ ...ACCOUNT, currency: 'USD', timezone: 'America/New_York' }, PAGE, PIXEL),
        BUSINESS,
        NOW,
      ),
    );
    expect(health.canRunAds).toBe(true);
    expect(tone(health, 'currency')).toBe('warning');
    expect(tone(health, 'timezone')).toBe('warning');
  });

  it('says what Facebook did not share', () => {
    const health = adAccountHealth(
      assets({ ...ACCOUNT, timezone: null, hasPaymentMethod: null }, PAGE, PIXEL),
      BUSINESS,
      NOW,
    );
    expect(tone(health, 'timezone')).toBe('unknown');
    expect(tone(health, 'payment')).toBe('unknown');
    expect(checked(health).canRunAds).toBe(true);
  });

  it('warns about a missing, unchosen or quiet Pixel', () => {
    expect(
      tone(
        adAccountHealth(assets({ ...ACCOUNT, pixelExternalIds: [] }, PAGE), BUSINESS, NOW),
        'pixel',
      ),
    ).toBe('warning');
    expect(
      tone(
        adAccountHealth(assets(ACCOUNT, PAGE, { ...PIXEL, selected: false }), BUSINESS, NOW),
        'pixel',
      ),
    ).toBe('warning');
    const quiet = checked(
      adAccountHealth(
        assets(ACCOUNT, PAGE, { ...PIXEL, lastEventAt: '2026-12-01T00:00:00Z' }),
        BUSINESS,
        NOW,
      ),
    );
    expect(quiet.checks.find((check) => check.id === 'pixel')?.detail).toMatch(/last 7 days/);
    expect(quiet.canRunAds).toBe(true);
  });
});
