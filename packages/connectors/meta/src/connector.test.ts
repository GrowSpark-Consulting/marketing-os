import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  appsecretProof,
  buildLoginUrl,
  checkAdAccount,
  classifyMetaError,
  createMetaClient,
  debugToken,
  exchangeCode,
  grantedPermissions,
  loadMetaConfig,
  META_GRAPH_API_VERSION,
  MetaApiError,
  MetaConfigError,
  parseSignedRequest,
  readAdAccount,
  readMe,
  readUsage,
  signRequestForTest,
  syncAssets,
  type MetaClientOptions,
} from './index.js';
import {
  blockRealFetch,
  fixture,
  fixtureFetch,
  TEST_APP_SECRET,
  TEST_CONFIG,
  TEST_TOKEN,
  type Recorded,
} from './test-support.js';

beforeAll(() => {
  blockRealFetch();
});

function clientWith(
  routes: Record<string, Recorded | Recorded[]>,
  extra: Partial<MetaClientOptions> = {},
) {
  const recorded = fixtureFetch(routes);
  const sleeps: number[] = [];
  let clock = 1_700_000_000_000;
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    ...extra,
  });
  return { client, urls: recorded.urls, sleeps, advance: (ms: number) => (clock += ms) };
}

async function failure(promise: Promise<unknown>): Promise<MetaApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MetaApiError) return error;
    throw error;
  }
  throw new Error('Expected a MetaApiError');
}

describe('config and login URL', () => {
  it('pins v27.0 and builds the Login for Business URL from server settings only', () => {
    expect(META_GRAPH_API_VERSION).toBe('v27.0');
    const config = loadMetaConfig(
      {
        META_APP_ID: '111222333444555',
        META_APP_SECRET: TEST_APP_SECRET,
        META_LOGIN_CONFIG_ID: '999888777666555',
      },
      'https://app.example.com/',
    );
    expect(config?.redirectUri).toBe('https://app.example.com/connections/meta/callback');
    expect(config?.graphApiVersion).toBe('v27.0');
    if (config === null) throw new Error('unreachable');
    const url = new URL(buildLoginUrl(config, 'S'.repeat(43)));
    expect(url.origin).toBe('https://www.facebook.com');
    expect(url.pathname).toBe('/v27.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '111222333444555',
      redirect_uri: 'https://app.example.com/connections/meta/callback',
      state: 'S'.repeat(43),
      config_id: '999888777666555',
      response_type: 'code',
    });
    expect(url.toString()).not.toContain(TEST_APP_SECRET);
  });

  it('is off when nothing is set, and refuses half a configuration without echoing values', () => {
    expect(loadMetaConfig({}, 'http://localhost:3000')).toBeNull();
    expect(() =>
      loadMetaConfig({ META_APP_ID: '1', META_APP_SECRET: 'short' }, 'http://localhost:3000'),
    ).toThrow(MetaConfigError);
    try {
      loadMetaConfig({ META_APP_ID: '1', META_APP_SECRET: 'short' }, 'http://localhost:3000');
    } catch (error) {
      expect(String(error)).not.toContain('short');
    }
  });
});

describe('every call', () => {
  it('goes to the pinned version with appsecret_proof (HMAC-SHA256 of the token, hex)', async () => {
    const { client, urls } = clientWith({ me: fixture('me') });
    await readMe(client, TEST_TOKEN);
    const url = urls[0];
    expect(url?.origin).toBe('https://graph.facebook.com');
    expect(url?.pathname).toBe('/v27.0/me');
    const expected = createHmac('sha256', TEST_APP_SECRET).update(TEST_TOKEN).digest('hex');
    expect(url?.searchParams.get('appsecret_proof')).toBe(expected);
    expect(appsecretProof(TEST_TOKEN, TEST_APP_SECRET)).toBe(expected);
  });

  it('times out and maps a hang to unavailable', async () => {
    const client = createMetaClient({
      config: TEST_CONFIG,
      timeoutMs: 20,
      maxRetries: 0,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    });
    const error = await failure(readMe(client, TEST_TOKEN));
    expect(error.kind).toBe('unavailable');
  });

  it('never puts Meta message text in the error', async () => {
    const { client } = clientWith({ me: fixture('error-permission') });
    const error = await failure(readMe(client, TEST_TOKEN));
    expect(error.message).not.toContain('recorded');
    expect(error.message).not.toContain('EAA');
    expect(error.info.fbtraceId).toBe('AbCdEf123_trace');
  });
});

describe('error mapping', () => {
  it.each([
    ['error-token-expired', 'token_expired', 'token_expired'],
    ['error-token-invalid', 'token_expired', 'token_invalid'],
    ['error-app-removed', 'token_expired', 'access_removed'],
    ['error-permission', 'permission_missing', null],
    ['error-blocked', 'account_disabled', null],
    ['oauth-code-rejected', 'unknown', null],
  ] as const)('%s → %s', async (name, kind, tokenProblem) => {
    const { client } = clientWith({ me: fixture(name) });
    const error = await failure(readMe(client, TEST_TOKEN));
    expect(error.kind).toBe(kind);
    expect(error.info.tokenProblem).toBe(tokenProblem);
  });

  it('classifies rate-limit and transient codes', () => {
    for (const code of [4, 17, 32, 341, 613, 80000, 80004, 80014]) {
      expect(classifyMetaError(400, { error: { code } }).kind).toBe('rate_limited');
    }
    expect(classifyMetaError(500, { error: { code: 1 } }).kind).toBe('unavailable');
    expect(classifyMetaError(502, 'not json').kind).toBe('unavailable');
    expect(classifyMetaError(400, { error: { code: 10 } }).kind).toBe('permission_missing');
    expect(classifyMetaError(400, { error: { code: 299 } }).kind).toBe('permission_missing');
  });
});

describe('back-off', () => {
  it('retries an outage with exponential back-off, then succeeds', async () => {
    const { client, sleeps } = clientWith({
      me: [fixture('error-server'), fixture('error-transient'), fixture('me')],
    });
    await expect(readMe(client, TEST_TOKEN)).resolves.toEqual({
      id: '61550000000001',
      clientBusinessId: '9876543210',
    });
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('a rate limit with a long regain time fails at once with retryAfterSeconds, and blocks later calls', async () => {
    const { client, urls } = clientWith({ me: [fixture('error-rate-limit'), fixture('me')] });
    const first = await failure(readMe(client, TEST_TOKEN));
    expect(first.kind).toBe('rate_limited');
    expect(first.info.retryAfterSeconds).toBe(300);
    // Meta said 5 minutes: the next call does not even reach Meta.
    const second = await failure(readMe(client, TEST_TOKEN));
    expect(second.kind).toBe('rate_limited');
    expect(urls).toHaveLength(1);
  });

  it('a short rate limit is waited out instead of failing', async () => {
    const { client, sleeps } = clientWith(
      { me: [fixture('error-rate-limit-no-hint'), fixture('me')] },
      { maxWaitMs: 120_000 },
    );
    await expect(readMe(client, TEST_TOKEN)).resolves.toMatchObject({ id: '61550000000001' });
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1000);
  });

  it('slows down above 80 % usage', async () => {
    const { client, sleeps } = clientWith({ me: [fixture('usage-high'), fixture('me')] });
    await readMe(client, TEST_TOKEN);
    expect(sleeps).toEqual([]);
    await readMe(client, TEST_TOKEN);
    expect(sleeps).toEqual([1500]);
  });

  it('reads every usage header', () => {
    const headers = new Headers({
      'x-app-usage': JSON.stringify({ call_count: 10, total_time: 5, total_cputime: 3 }),
      'x-ad-account-usage': JSON.stringify({ acc_id_util_pct: 100, reset_time_duration: 90 }),
      'x-business-use-case-usage': JSON.stringify({
        '1': [{ type: 'ads_management', call_count: 50, estimated_time_to_regain_access: 0 }],
      }),
    });
    // Day 15: the app-wide limit (X-App-Usage) is kept apart from the ad account's own limits.
    expect(readUsage(headers)).toEqual({
      maxPercent: 100,
      regainSeconds: 90,
      app: { maxPercent: 10, regainSeconds: 0 },
      scoped: { maxPercent: 100, regainSeconds: 90 },
      reported: true,
    });
    expect(readUsage(new Headers({ 'x-app-usage': 'not json' }))).toEqual({
      maxPercent: 0,
      regainSeconds: 0,
      app: { maxPercent: 0, regainSeconds: 0 },
      scoped: { maxPercent: 0, regainSeconds: 0 },
      reported: false,
    });
  });
});

describe('paging', () => {
  it('follows the after cursor until paging.next is gone, every page with appsecret_proof', async () => {
    const { client, urls } = clientWith({
      'act_1001001001/adspixels': [fixture('adspixels-page1'), fixture('adspixels-page2')],
    });
    const items = await client.getAll(TEST_TOKEN, 'act_1001001001/adspixels');
    expect(items).toHaveLength(2);
    expect(urls).toHaveLength(2);
    expect(urls[1]?.searchParams.get('after')).toBe('QVFIUnZ');
    expect(urls[1]?.searchParams.get('appsecret_proof')).toBeTruthy();
  });
});

describe('connect calls', () => {
  it('exchanges the code on the server with redirect_uri', async () => {
    const { client, urls } = clientWith({ 'oauth/access_token': fixture('oauth-exchange') });
    const token = await exchangeCode(client, 'the-code');
    expect(token.accessToken).toBe(TEST_TOKEN);
    expect(token.expiresIn).toBeNull();
    expect(urls[0]?.searchParams.get('redirect_uri')).toBe(TEST_CONFIG.redirectUri);
    expect(urls[0]?.searchParams.get('code')).toBe('the-code');
  });

  it('reads granted permissions (declined and expired are not granted)', async () => {
    const { client } = clientWith({ 'me/permissions': fixture('permissions-missing') });
    const granted = await grantedPermissions(client, TEST_TOKEN);
    expect(granted).not.toContain('leads_retrieval');
    expect(granted).not.toContain('instagram_basic');
    expect(granted).toContain('ads_management');
  });

  it('reads debug_token with the app token and the chosen assets per permission', async () => {
    const { client, urls } = clientWith({ debug_token: fixture('debug-token') });
    const facts = await debugToken(client, TEST_TOKEN);
    expect(facts.isValid).toBe(true);
    expect(facts.expiresAt).toBeNull();
    expect(facts.targets.get('ads_management')).toEqual(['1001001001', '1001001002']);
    expect(urls[0]?.searchParams.get('access_token')).toBe(
      `${TEST_CONFIG.appId}|${TEST_CONFIG.appSecret}`,
    );
  });
});

describe('ad account checks (each cannotRunReason from fixtures)', () => {
  it.each([
    ['ad-account-active', true, null, 'active'],
    ['ad-account-disabled', false, 'disabled', 'disabled'],
    ['ad-account-unsettled', false, 'unsettled_payment', 'payment_issue'],
    ['ad-account-pending-settlement', false, 'unsettled_payment', 'payment_issue'],
    ['ad-account-grace-period', false, 'in_grace_period', 'payment_issue'],
    ['ad-account-risk-review', false, 'pending_review', 'under_review'],
    ['ad-account-pending-closure', false, 'pending_closure', 'closing'],
    ['ad-account-closed', false, 'closed', 'closed'],
    ['ad-account-unknown-status', false, 'other', 'unknown'],
    ['ad-account-no-payment', false, 'no_payment_method', 'active'],
    ['ad-account-spend-cap-reached', false, 'spend_cap_reached', 'active'],
    ['ad-account-payment-unknown', true, null, 'active'],
  ] as const)('%s', async (name, canRunAds, reason, status) => {
    const { client } = clientWith({ act_1001001001: fixture(name), act_1001001002: fixture(name) });
    const check = checkAdAccount(await readAdAccount(client, TEST_TOKEN, '1001001001'));
    expect(check.canRunAds).toBe(canRunAds);
    expect(check.cannotRunReason).toBe(reason);
    expect(check.accountStatus).toBe(status);
    expect(check.nextStep === null).toBe(canRunAds);
  });

  it('reads money as minor units and Meta 0 spend cap as none', async () => {
    const { client } = clientWith({ act_1001001001: fixture('ad-account-active') });
    const check = checkAdAccount(await readAdAccount(client, TEST_TOKEN, '1001001001'));
    expect(check.spendCapMinor).toBeNull();
    expect(check.amountSpentMinor).toBe(1_250_000);
    expect(check.hasPaymentMethod).toBe(true);
  });

  it('gives our words for the disable reason, never Meta text', async () => {
    const { client } = clientWith({ act_1001001002: fixture('ad-account-disabled') });
    const check = checkAdAccount(await readAdAccount(client, TEST_TOKEN, '1001001002'));
    expect(check.disableReason).toBe('ads_integrity_policy');
    expect(check.metaReasonText).toMatch(/advertising policies/);
  });
});

describe('asset sync', () => {
  const routes = () => ({
    '9876543210': fixture('business'),
    act_1001001001: fixture('ad-account-no-payment'),
    act_1001001002: fixture('ad-account-disabled'),
    'act_1001001001/adspixels': [fixture('adspixels-page1'), fixture('adspixels-page2')],
    'act_1001001002/adspixels': fixture('adspixels-empty'),
    'act_1001001001/promote_pages': fixture('promote-pages'),
    'act_1001001002/promote_pages': fixture('error-permission'),
    '2001001001': fixture('page'),
    '3001001001': fixture('ig-user'),
    debug_token: fixture('debug-token'),
  });

  it('lists the chosen ad accounts, Pages, Instagram accounts and Pixels with their checks', async () => {
    const { client } = clientWith(routes());
    const facts = await debugToken(client, TEST_TOKEN);
    const snapshot = await syncAssets(client, {
      token: TEST_TOKEN,
      facts,
      clientBusinessId: '9876543210',
      grantedPermissions: facts.scopes,
      business: { currency: 'INR', timezone: 'Asia/Kolkata' },
      now: new Date('2026-12-23T00:00:00Z'),
    });
    expect(snapshot.portfolio).toEqual({
      externalId: '9876543210',
      name: 'Sunrise Dental Portfolio',
    });
    const byId = new Map(
      snapshot.assets.map((asset) => [`${asset.kind}:${asset.externalId}`, asset]),
    );
    const main = byId.get('ad_account:1001001001');
    expect(main).toMatchObject({
      cannotRunReason: 'no_payment_method',
      warnings: ['no_payment_method', 'currency_mismatch', 'timezone_mismatch'],
      pixelExternalIds: ['4001001001', '4001001002'],
      // promote_pages, limited to the Pages shared with us.
      linkedPageExternalIds: ['2001001001'],
    });
    expect(byId.get('ad_account:1001001002')).toMatchObject({
      problems: ['account_disabled'],
      linkedPageExternalIds: [],
    });
    expect(byId.get('page:2001001001')).toMatchObject({ instagramAccountExternalId: '3001001001' });
    expect(byId.get('instagram_account:3001001001')).toMatchObject({
      username: 'sunrisedental.in',
      pageExternalId: '2001001001',
    });
    expect(byId.get('pixel:4001001001')?.warnings).toEqual([]);
    expect(byId.get('pixel:4001001002')?.warnings).toEqual(['pixel_not_receiving_events']);
  });

  it('stops on an expired token (the caller marks the connection)', async () => {
    const { client } = clientWith({ ...routes(), act_1001001001: fixture('error-token-expired') });
    const facts = await debugToken(client, TEST_TOKEN);
    const error = await failure(
      syncAssets(client, {
        token: TEST_TOKEN,
        facts,
        clientBusinessId: '9876543210',
        grantedPermissions: facts.scopes,
        business: { currency: 'INR', timezone: 'Asia/Kolkata' },
        now: new Date(),
      }),
    );
    expect(error.kind).toBe('token_expired');
  });
});

describe('signed_request', () => {
  const payload = { algorithm: 'HMAC-SHA256', issued_at: 1_766_400_000, user_id: '61550000000001' };

  it('verifies a good one', () => {
    expect(
      parseSignedRequest(signRequestForTest(payload, TEST_APP_SECRET), TEST_APP_SECRET),
    ).toEqual({
      userId: '61550000000001',
      issuedAt: 1_766_400_000,
    });
  });

  it.each([
    ['another secret', signRequestForTest(payload, 'another-secret-0123456789abcdef')],
    [
      'a tampered payload',
      `${signRequestForTest(payload, TEST_APP_SECRET).split('.')[0] ?? ''}.${Buffer.from(JSON.stringify({ ...payload, user_id: '1' })).toString('base64url')}`,
    ],
    ['another algorithm', signRequestForTest({ ...payload, algorithm: 'NONE' }, TEST_APP_SECRET)],
    ['no dot', 'abc'],
    ['not a string', 42],
    ['too long', `a.${'b'.repeat(9000)}`],
  ])('refuses %s', (_name, value) => {
    expect(parseSignedRequest(value, TEST_APP_SECRET)).toBeNull();
  });
});
