import {
  AD_ACCOUNT_CANNOT_RUN_REASONS,
  type ConnectedAsset,
  type ConnectedAssets,
} from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { adAccountHealth, type AdAccountHealth } from './ad-account-checks';

const BUSINESS = { currency: 'INR', timezone: 'Asia/Kolkata', locale: 'en-IN' };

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
    expect(adAccountHealth(assets({ ...ACCOUNT, selected: false }), BUSINESS)).toEqual({
      status: 'no_account',
    });
  });

  it('passes every check for a healthy account with a Page and a live Pixel', () => {
    const health = checked(adAccountHealth(assets(ACCOUNT, PAGE, PIXEL), BUSINESS));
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
      adAccountHealth(assets({ ...ACCOUNT, hasPaymentMethod: false }, PIXEL), BUSINESS),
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
    );
    expect(tone(disabled, 'status')).toBe('fail');
    const unpaid = checked(
      adAccountHealth(assets({ ...ACCOUNT, accountStatus: 'payment_issue' }, PAGE), BUSINESS),
    );
    expect(unpaid.reasons[0]).toMatch(/unpaid balance/);
  });

  it('blocks an active account Marketing OS lacks access to', () => {
    const health = checked(
      adAccountHealth(
        assets({ ...ACCOUNT, usable: false, problems: ['insufficient_access'] }, PAGE),
        BUSINESS,
      ),
    );
    expect(health.canRunAds).toBe(false);
    expect(health.reasons[0]).toMatch(/full control/);
  });

  it('warns, without blocking, on another currency or time zone', () => {
    const health = checked(
      adAccountHealth(
        assets(
          {
            ...ACCOUNT,
            currency: 'USD',
            timezone: 'America/New_York',
            warnings: ['currency_mismatch', 'timezone_mismatch'],
          },
          PAGE,
          PIXEL,
        ),
        BUSINESS,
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
    );
    expect(tone(health, 'timezone')).toBe('unknown');
    expect(tone(health, 'payment')).toBe('unknown');
    expect(checked(health).canRunAds).toBe(true);
  });

  it('warns about a missing, unchosen or quiet Pixel', () => {
    expect(
      tone(adAccountHealth(assets({ ...ACCOUNT, pixelExternalIds: [] }, PAGE), BUSINESS), 'pixel'),
    ).toBe('warning');
    expect(
      tone(
        adAccountHealth(assets(ACCOUNT, PAGE, { ...PIXEL, selected: false }), BUSINESS),
        'pixel',
      ),
    ).toBe('warning');
    const quiet = checked(
      adAccountHealth(
        assets(ACCOUNT, PAGE, { ...PIXEL, warnings: ['pixel_not_receiving_events'] }),
        BUSINESS,
      ),
    );
    expect(quiet.checks.find((check) => check.id === 'pixel')?.detail).toMatch(
      /not received events/,
    );
    expect(quiet.canRunAds).toBe(true);
  });

  it('trusts the API, not its own comparison, for currency, time zone and Pixel', () => {
    const health = adAccountHealth(
      assets({ ...ACCOUNT, currency: 'USD', timezone: 'America/New_York' }, PAGE, {
        ...PIXEL,
        lastEventAt: '2020-01-01T00:00:00Z',
      }),
      BUSINESS,
    );
    expect(tone(health, 'currency')).toBe('pass');
    expect(tone(health, 'timezone')).toBe('pass');
    expect(tone(health, 'pixel')).toBe('pass');
  });
});

describe('adAccountHealth: the API says why ads cannot run', () => {
  const REASON = { metaReasonText: 'Why, in our words.', nextStep: 'What to do next.' };

  it.each(
    AD_ACCOUNT_CANNOT_RUN_REASONS.map(
      (reason) =>
        [
          reason,
          reason === 'no_payment_method'
            ? 'payment'
            : reason === 'spend_cap_reached'
              ? 'spending'
              : 'status',
        ] as const,
    ),
  )('%s: one failing row (%s) with the reason and the next step', (cannotRunReason, row) => {
    const health = checked(
      adAccountHealth(
        assets(
          {
            ...ACCOUNT,
            canRunAds: false,
            cannotRunReason,
            ...REASON,
            hasPaymentMethod: cannotRunReason !== 'no_payment_method',
          },
          PAGE,
          PIXEL,
        ),
        BUSINESS,
      ),
    );
    expect(health.canRunAds).toBe(false);
    expect(health.reasons).toHaveLength(1);
    expect(health.reasons[0]).toContain('Why, in our words. What to do next.');
    expect(health.checks.filter((item) => item.tone === 'fail').map((item) => item.id)).toEqual([
      row,
    ]);
  });

  it('never says ads can run when the API sent no words for the reason', () => {
    const health = checked(
      adAccountHealth(
        assets({ ...ACCOUNT, canRunAds: false, cannotRunReason: 'other' }, PAGE, PIXEL),
        BUSINESS,
      ),
    );
    expect(health.canRunAds).toBe(false);
    expect(tone(health, 'status')).toBe('fail');
  });

  it('shows the spending limit and the spend', () => {
    const detail = (extra: Partial<typeof ACCOUNT>) =>
      checked(adAccountHealth(assets({ ...ACCOUNT, ...extra }, PAGE, PIXEL), BUSINESS)).checks.find(
        (item) => item.id === 'spending',
      );
    const amountSpent = { amountMinor: 1250000, currency: 'INR' };
    const spendCap = { amountMinor: 5000000, currency: 'INR' };
    expect(detail({ spendCap, amountSpent })?.detail).toBe(
      '₹12,500.00 spent of the ₹50,000.00 limit on Facebook.',
    );
    expect(detail({ spendCap: null, amountSpent })?.detail).toContain('No spending limit');
    expect(detail({ spendCap, amountSpent: null })?.tone).toBe('unknown');
    // Not sent at all (optional in the contract): no row, rather than a guess.
    expect(detail({})).toBeUndefined();
  });

  it('needs a Page this ad account can promote', () => {
    const health = (linkedPageExternalIds: string[]) =>
      adAccountHealth(assets({ ...ACCOUNT, linkedPageExternalIds }, PAGE, PIXEL), BUSINESS);
    expect(tone(health(['2001001001']), 'page')).toBe('pass');
    expect(tone(health([]), 'page')).toBe('fail');
  });
});
