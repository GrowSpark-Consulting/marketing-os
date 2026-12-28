/** Creating, finding, switching on and deleting campaigns on Meta (day 19), on recorded responses. */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createMetaClient,
  createMemoryMetaLimiter,
  createPausedObject,
  deleteObject,
  explainPublishError,
  findByReference,
  MetaApiError,
  metaTime,
  readObjectStatus,
  readSavedAudienceTargeting,
  setAdSetStart,
  setObjectStatus,
} from './index.js';
import {
  blockRealFetch,
  fixture,
  fixtureFetch,
  TEST_CONFIG,
  TEST_TOKEN,
  type Recorded,
} from './test-support.js';

beforeAll(() => {
  blockRealFetch();
});

const ACCOUNT = '1001001001';
const CAMPAIGN = '120210000000010001';

function clientWith(routes: Record<string, Recorded | Recorded[]>) {
  const recorded = fixtureFetch(routes);
  const lines: string[] = [];
  const limiter = createMemoryMetaLimiter();
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    sleep: () => Promise.resolve(),
    businessKey: () => 'biz',
    limiter: {
      ...limiter,
      tryAcquire: (key, options) => {
        if (key !== 'app') lines.push(key);
        return limiter.tryAcquire(key, options);
      },
    },
  });
  return { client, recorded, lines };
}
const kindOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'done',
    (error: unknown) => (error instanceof MetaApiError ? error.kind : error),
  );

describe('createPausedObject', () => {
  it('always writes PAUSED, sends lists and objects as JSON, and returns the ID', async () => {
    const { client, recorded, lines } = clientWith({
      [`POST act_${ACCOUNT}/campaigns`]: fixture('campaign-created'),
    });
    await expect(
      createPausedObject(client, TEST_TOKEN, ACCOUNT, 'campaigns', {
        name: 'Check-up',
        special_ad_categories: ['NONE'],
        daily_budget: 50_000,
        is_adset_budget_sharing_enabled: false,
        end_time: undefined,
      }),
    ).resolves.toBe(CAMPAIGN);
    expect(Object.fromEntries(recorded.requests[0]?.form ?? [])).toEqual({
      name: 'Check-up',
      special_ad_categories: '["NONE"]',
      daily_budget: '50000',
      is_adset_budget_sharing_enabled: 'false',
      status: 'PAUSED',
    });
    expect(lines).toEqual([`biz:act_${ACCOUNT}`]);
  });

  it('refuses a status from the caller, and gives a creative none', async () => {
    const { client, recorded } = clientWith({
      [`POST act_${ACCOUNT}/adcreatives`]: fixture('ad-creative-created'),
    });
    await expect(
      createPausedObject(client, TEST_TOKEN, ACCOUNT, 'ads', { status: 'ACTIVE' }),
    ).rejects.toThrow('sets the status itself');
    await createPausedObject(client, TEST_TOKEN, ACCOUNT, 'adcreatives', { name: 'x' });
    expect(recorded.requests).toHaveLength(1);
    expect(recorded.requests[0]?.form?.has('status')).toBe(false);
  });

  it.each([
    ['an outage', fixture('error-server')],
    ['an answer without an ID', fixture('object-changed')],
  ])('is sent once: %s is "not known", never repeated', async (_name, answer) => {
    const { client, recorded } = clientWith({ [`POST act_${ACCOUNT}/ads`]: answer });
    expect(
      await kindOf(createPausedObject(client, TEST_TOKEN, ACCOUNT, 'ads', { name: 'x' })),
    ).toBe('unavailable');
    expect(recorded.requests).toHaveLength(1);
  });
});

describe('findByReference', () => {
  const list = (names: string[]) => ({
    status: 200,
    body: { data: names.map((name, i) => ({ id: String(500 + i), name })), paging: {} },
  });

  it('finds the object by our reference in its name, under the ad account or a parent', async () => {
    const { client } = clientWith({
      [`act_${ACCOUNT}/campaigns`]: list(['Other', 'Check-up [MOS-abc]']),
      [`${CAMPAIGN}/adsets`]: list(['Check-up [MOS-def]']),
    });
    const find = (edge: 'campaigns' | 'adsets', ref: string) =>
      findByReference(
        client,
        TEST_TOKEN,
        ACCOUNT,
        edge,
        edge === 'adsets' ? { objectId: CAMPAIGN } : { adAccount: true },
        ref,
      );
    expect(await find('campaigns', '[MOS-abc]')).toBe('501');
    expect(await find('adsets', '[MOS-def]')).toBe('500');
    expect(await find('campaigns', '[MOS-nope]')).toBeNull();
  });

  it('does not say "not there" when the list was cut off', async () => {
    const client = {
      getAll: () =>
        Promise.resolve(Array.from({ length: 10_000 }, (_, i) => ({ id: String(i), name: 'x' }))),
    };
    expect(
      await kindOf(
        findByReference(client, TEST_TOKEN, ACCOUNT, 'adcreatives', { adAccount: true }, '[MOS-a]'),
      ),
    ).toBe('unavailable');
  });
});

describe('changing and deleting', () => {
  it('switches on and moves the start in the ad account’s line, and repeats after an outage', async () => {
    const { client, recorded, lines } = clientWith({
      [`POST ${CAMPAIGN}`]: [fixture('error-server'), fixture('object-changed')],
    });
    await setObjectStatus(client, TEST_TOKEN, ACCOUNT, CAMPAIGN, 'ACTIVE');
    await setAdSetStart(client, TEST_TOKEN, ACCOUNT, CAMPAIGN, new Date('2026-12-30T03:30:00Z'));
    expect(recorded.requests.map((r) => Object.fromEntries(r.form ?? []))).toEqual([
      { status: 'ACTIVE' },
      { status: 'ACTIVE' },
      { start_time: '2026-12-30T03:30:00+0000' },
    ]);
    expect(new Set(lines)).toEqual(new Set([`biz:act_${ACCOUNT}`]));
    expect(metaTime(new Date('2026-12-30T03:30:00.123Z'))).toBe('2026-12-30T03:30:00+0000');
  });

  it('reads what Meta does with an ad', async () => {
    const { client } = clientWith({ '9': fixture('ad-in-review') });
    expect(await readObjectStatus(client, TEST_TOKEN, ACCOUNT, '9')).toEqual({
      status: 'ACTIVE',
      effectiveStatus: 'PENDING_REVIEW',
    });
  });

  it('deletes; one already gone is fine, one that is still there is not', async () => {
    const refused = fixture('error-invalid-parameter');
    const run = (routes: Record<string, Recorded>) =>
      kindOf(deleteObject(clientWith(routes).client, TEST_TOKEN, ACCOUNT, CAMPAIGN));
    expect(await run({ [`DELETE ${CAMPAIGN}`]: fixture('object-changed') })).toBe('done');
    expect(
      await run({ [`DELETE ${CAMPAIGN}`]: refused, [CAMPAIGN]: fixture('object-deleted') }),
    ).toBe('done');
    expect(await run({ [`DELETE ${CAMPAIGN}`]: refused, [CAMPAIGN]: refused })).toBe('done');
    expect(
      await run({ [`DELETE ${CAMPAIGN}`]: refused, [CAMPAIGN]: fixture('object-paused') }),
    ).toBe('unknown');
    expect(await run({ [`DELETE ${CAMPAIGN}`]: fixture('error-permission') })).toBe(
      'permission_missing',
    );
  });

  it('reads the targeting of a saved audience', async () => {
    const { client } = clientWith({ '23850000000010001': fixture('saved-audience-targeting') });
    expect(
      await readSavedAudienceTargeting(client, TEST_TOKEN, ACCOUNT, '23850000000010001'),
    ).toMatchObject({ age_min: 25, geo_locations: { countries: ['IN'] } });
  });
});

it('explains the refusals we know, and leaves the others to their number', () => {
  const info = (code: number, subcode: number | null) => ({
    kind: 'unknown' as const,
    httpStatus: 400,
    code,
    subcode,
    fbtraceId: null,
    tokenProblem: null,
    retryAfterSeconds: null,
  });
  expect(explainPublishError(info(100, 1885272))?.message).toContain('budget is too low');
  expect(explainPublishError(info(270, null))?.nextStep).toContain('support');
  expect(explainPublishError(info(100, 1487390))).toBeNull();
});
