/** Day 18: sending an image to the ad account's image library, and the buttons Meta allows. */
import { CALL_TO_ACTIONS } from '@marketing-os/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CALL_TO_ACTION_CODES,
  callToActionsFor,
  createMemoryMetaLimiter,
  createMetaClient,
  MetaApiError,
  UPLOAD_TIMEOUT_MS,
  uploadAdImage,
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
const PATH = `POST act_${ACCOUNT}/adimages`;

function clientWith(routes: Record<string, Recorded | Recorded[]>) {
  const recorded = fixtureFetch(routes);
  const inits: RequestInit[] = [];
  const locks: { key: string; lockMs: number; exclusive: boolean }[] = [];
  const limiter = createMemoryMetaLimiter();
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: (input, init) => {
      if (init !== undefined) inits.push(init);
      return recorded.fetch(input, init);
    },
    sleep: () => Promise.resolve(),
    businessKey: () => 'biz',
    limiter: {
      ...limiter,
      tryAcquire: (key, options) => {
        locks.push({ key, lockMs: options.lockMs, exclusive: options.exclusive });
        return limiter.tryAcquire(key, options);
      },
    },
  });
  return { client, recorded, inits, locks };
}

describe('uploadAdImage', () => {
  it('sends the file as base64 in multipart form data, in the ad account’s line, and returns the hash', async () => {
    const { client, recorded, inits, locks } = clientWith({ [PATH]: fixture('ad-image-uploaded') });
    // A view into a larger buffer: only its own bytes may be sent.
    const bytes = new Uint8Array([9, 9, 1, 2, 3, 250]).subarray(2);
    await expect(uploadAdImage(client, TEST_TOKEN, ACCOUNT, bytes)).resolves.toBe(
      '02bee5277ec507b6fd0f9b9ff2f22d9c',
    );
    expect(recorded.requests).toHaveLength(1);
    expect([...(recorded.requests[0]?.form ?? [])]).toEqual([['bytes', 'AQID+g==']]);
    expect(recorded.urls[0]?.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
    // fetch writes the multipart header itself; ours would miss the boundary.
    expect(inits[0]?.body).toBeInstanceOf(FormData);
    expect(new Headers(inits[0]?.headers).get('content-type')).toBeNull();
    // The line stays closed longer than the longer time-out.
    const own = locks.find((lock) => lock.key === `biz:act_${ACCOUNT}`);
    expect(own?.exclusive).toBe(true);
    expect(own?.lockMs).toBeGreaterThan(UPLOAD_TIMEOUT_MS);
  });

  it('never sends twice by itself: an outage is the caller’s to try again', async () => {
    const { client, recorded } = clientWith({
      [PATH]: [fixture('error-server'), fixture('ad-image-uploaded')],
    });
    await expect(
      uploadAdImage(client, TEST_TOKEN, ACCOUNT, new Uint8Array([1])),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(recorded.requests).toHaveLength(1);
  });

  it('tells a refused file from an answer without a hash', async () => {
    const refused = clientWith({ [PATH]: fixture('error-image-refused') });
    await expect(
      uploadAdImage(refused.client, TEST_TOKEN, ACCOUNT, new Uint8Array([1])),
    ).rejects.toMatchObject({ kind: 'unknown' });
    const empty = clientWith({ [PATH]: { status: 200, body: { images: {} } } });
    const error: unknown = await uploadAdImage(
      empty.client,
      TEST_TOKEN,
      ACCOUNT,
      new Uint8Array([1]),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MetaApiError);
    expect((error as MetaApiError).kind).toBe('unavailable');
  });
});

describe('buttons', () => {
  it('an instant form takes only the six Meta names for lead ads', () => {
    expect(callToActionsFor(['instant_form'])).toEqual([
      'learn_more',
      'sign_up',
      'get_quote',
      'apply_now',
      'subscribe',
      'download',
    ]);
    expect(callToActionsFor(['whatsapp_chat'])).toEqual(['whatsapp_message']);
    expect(callToActionsFor(['landing_page'])).toContain('book_now');
    expect(callToActionsFor([])).toEqual([]);
  });

  it('every button has Meta’s value', () => {
    expect(CALL_TO_ACTIONS.map((value) => CALL_TO_ACTION_CODES[value])).toEqual(
      CALL_TO_ACTIONS.map((value) => value.toUpperCase()),
    );
  });
});
