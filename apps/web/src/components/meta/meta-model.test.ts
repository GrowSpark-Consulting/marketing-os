import { describe, expect, it } from 'vitest';
import {
  ALL_ASSETS,
  clearKind,
  filterAssets,
  isUsable,
  permissionLabel,
  readMetaCallback,
  selectionChange,
  selectionSummary,
  statusBadge,
  toMetaAssetView,
  toggleAsset,
  type MetaAsset,
  type MetaAssetKindOption,
} from './meta-model';

// Test fixtures only.
const KINDS: MetaAssetKindOption[] = [
  { kind: 'ad_account', label: 'ad accounts', singular: 'ad account', multiple: false },
  { kind: 'page', label: 'Facebook Pages', singular: 'Facebook Page', multiple: true },
];

const asset = (id: string, kind: MetaAsset['kind'], name: string, unavailable?: string) =>
  ({ id, kind, name, detail: null, unavailableReason: unavailable ?? null }) satisfies MetaAsset;

const MAIN = asset('act_1', 'ad_account', 'Main ads');
const OLD = asset('act_2', 'ad_account', 'Old ads', 'This ad account is disabled.');
const FESTIVE = asset('act_3', 'ad_account', 'Festive ads');
const PAGE = asset('p1', 'page', 'Smile Clinic');
const KIDS_PAGE = asset('p2', 'page', 'Smile Clinic Kids');
const ASSETS = [MAIN, OLD, FESTIVE, PAGE, KIDS_PAGE];

describe('status', () => {
  it('labels every status and knows which ones work', () => {
    expect(statusBadge('active')).toEqual({ label: 'Connected', tone: 'success' });
    expect(statusBadge('needs_reconnect').tone).toBe('danger');
    expect(statusBadge('not_connected').label).toBe('Not connected');
    expect(statusBadge('disconnected').label).toBe('Disconnected');
    expect(isUsable('expiring')).toBe(true);
    expect(isUsable('needs_reconnect')).toBe(false);
    expect(isUsable('disconnected')).toBe(false);
  });

  it('describes permissions in plain words, including instagram_basic, keeping unknown names', () => {
    expect(permissionLabel('leads_retrieval')).toBe('Collect leads from your lead forms');
    expect(permissionLabel('instagram_basic')).toBe('Read your linked Instagram accounts');
    expect(permissionLabel('unknown_perm')).toBe('unknown_perm');
  });
});

describe('filterAssets', () => {
  it('filters by kind and by name or ID, ignoring case', () => {
    expect(filterAssets(ASSETS, { kind: 'page', query: '' }).map((a) => a.id)).toEqual([
      'p1',
      'p2',
    ]);
    expect(filterAssets(ASSETS, { kind: 'all', query: 'KIDS' }).map((a) => a.id)).toEqual(['p2']);
    expect(filterAssets(ASSETS, { kind: 'all', query: 'act_3' }).map((a) => a.id)).toEqual([
      'act_3',
    ]);
    expect(filterAssets(ASSETS, ALL_ASSETS)).toHaveLength(5);
  });
});

describe('toggleAsset', () => {
  it('adds and removes for kinds that allow several', () => {
    let selected: ReadonlySet<string> = new Set();
    selected = toggleAsset(selected, PAGE, ASSETS, KINDS);
    selected = toggleAsset(selected, KIDS_PAGE, ASSETS, KINDS);
    expect([...selected]).toEqual(['p1', 'p2']);
    selected = toggleAsset(selected, PAGE, ASSETS, KINDS);
    expect([...selected]).toEqual(['p2']);
  });

  it('replaces the other one for a kind that allows one', () => {
    const selected = toggleAsset(new Set(['act_1', 'p1']), FESTIVE, ASSETS, KINDS);
    expect([...selected].sort()).toEqual(['act_3', 'p1']);
  });

  it('never adds an unavailable asset, and enforces maxSelected limits', () => {
    const before = new Set<string>();
    expect(toggleAsset(before, OLD, ASSETS, KINDS)).toBe(before);

    const limitedKinds: MetaAssetKindOption[] = [
      { kind: 'page', label: 'Pages', singular: 'Page', multiple: true, maxSelected: 1 },
    ];
    const one = toggleAsset(new Set(), PAGE, ASSETS, limitedKinds);
    expect([...one]).toEqual(['p1']);
    const atLimit = toggleAsset(one, KIDS_PAGE, ASSETS, limitedKinds);
    expect([...atLimit]).toEqual(['p1']);
    expect([...toggleAsset(new Set(['act_2']), OLD, ASSETS, KINDS)]).toEqual([]);
  });
});

describe('clearKind', () => {
  it('removes every asset of one kind and keeps the rest', () => {
    expect([...clearKind(new Set(['act_1', 'p1', 'p2']), 'ad_account', ASSETS)]).toEqual([
      'p1',
      'p2',
    ]);
  });
});

describe('selectionChange and selectionSummary', () => {
  it('lists what saving would add, remove and keep', () => {
    const change = selectionChange(ASSETS, new Set(['act_1', 'p1']), new Set(['p1', 'p2']));
    expect(change.added.map((a) => a.id)).toEqual(['p2']);
    expect(change.removed.map((a) => a.id)).toEqual(['act_1']);
    expect(change.kept.map((a) => a.id)).toEqual(['p1']);
  });

  it('counts per kind with singular and plural labels', () => {
    expect(selectionSummary([MAIN, PAGE, KIDS_PAGE], KINDS, 'en-IN')).toBe(
      '1 ad account, 2 Facebook Pages',
    );
    expect(selectionSummary([], KINDS, 'en-IN')).toBe('Nothing selected');
  });
});

describe('readMetaCallback', () => {
  it('passes on the code and state', () => {
    expect(readMetaCallback('?code=abc&state=xyz')).toEqual({
      kind: 'complete',
      code: 'abc',
      state: 'xyz',
    });
  });

  it('tells a cancel from a refusal', () => {
    expect(
      readMetaCallback('?error=access_denied&error_reason=user_denied&error_description=Denied'),
    ).toEqual({ kind: 'cancelled' });
    expect(readMetaCallback('?error=server_error&error_description=Call+this+number')).toEqual({
      kind: 'denied',
    });
  });

  it('refuses a callback without both code and state', () => {
    expect(readMetaCallback('')).toEqual({ kind: 'invalid' });
    expect(readMetaCallback('?code=abc')).toEqual({ kind: 'invalid' });
    expect(readMetaCallback('?code=&state=x')).toEqual({ kind: 'invalid' });
  });
});

describe('toMetaAssetView: every problem and warning', () => {
  it('lists all of them, not only the first', () => {
    const view = toMetaAssetView({
      id: '01950000-0000-7000-8000-000000001009',
      externalId: '1001001009',
      name: 'Two problems',
      selected: false,
      usable: false,
      problems: ['account_payment_issue', 'insufficient_access'],
      warnings: ['no_payment_method', 'payment_method_unknown'],
      kind: 'ad_account',
      accountStatus: 'payment_issue',
      currency: 'INR',
      timezone: null,
      hasPaymentMethod: false,
      pixelExternalIds: [],
    });
    expect(view.unavailableReason).toContain('payment issue');
    expect(view.unavailableReason).toContain('enough access');
    expect(view.warning).toContain('No payment method');
    expect(view.warning).toContain('Could not check payment method');
  });
});
